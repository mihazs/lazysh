import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chmod,mkdir,readFile,symlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {expect,vi} from 'vitest';
import {HerdrFixture,herdrTools} from '../../../tests/support/androidHerdr';
import {SshFixture} from '../../../tests/support/sshFixture';
import {NativeGui} from './fixture';
import {socketInventory} from './socketOwner';
import {expectManagedHerdrClient,openOwnedSsh,ownedCompanionSsh,ownedSshGui,typeText} from './sshUi';
import {tmuxClients} from './tmuxPane';
import {finishNativeBinding,watchNativeBinding} from './bindingObservation';

type Browser=NonNullable<NativeGui['browser']>;
type Fixture=ReturnType<typeof ownedSshGui>;
type PromptKey={code:number;editor:boolean;trusted:boolean};
type AdmissionFailure='backpressure'|'input_closed'|'other';
type PromptWrite={code:number; route:'fetch'|'post'; outcome:'pending'|'unobserved'|'accepted'|'refused'|'fetch-failed'; cause?:AdmissionFailure};
type PromptTrace={keys:PromptKey[];writes:PromptWrite[];postObserved:boolean;truncated:boolean;protocol:{writes:number;bytes:number;maxBytes:number;refused:number;queueFull:number}};
type PromptTraceWindow=Window & {ownedPromptTrace?:{receipt:PromptTrace;stop:()=>void}};
const emptyPromptTrace=():PromptTrace=>({keys:[],writes:[],postObserved:false,truncated:false,protocol:{writes:0,bytes:0,maxBytes:0,refused:0,queueFull:0}});
const lines=(path:string)=>readFile(path,'utf8').then(text=>text.split('\n').filter(Boolean),()=>[] as string[]);
/** The session id the stand-in writes in every record of its transcript. */
const session='5f0c1d2e-0000-4000-8000-0000000000aa';
const opencodeSession='ses_5f0c1d2e00aa';
/** Which agent the tmux stand-in is: the file it keeps its conversation in (under the owned root), what it is launched as, and the name its reports carry. */
const flavours={
  claude:{transcript:'session.jsonl',report:'report',agent:'Claude Code'},
  opencode:{transcript:'data/opencode/opencode.db',report:'opencode',agent:'OpenCode'},
  gemini:{transcript:`tmp/fixture/chats/session-2026-11-04T10-00-${session.slice(0,8)}.jsonl`,report:'gemini',agent:'Gemini CLI'},
  grok:{transcript:`sessions/%2Fwork%2Ffixture/${session}/updates.jsonl`,report:'grok',agent:'Grok Build'},
} as const;
export type Flavour=keyof typeof flavours;
const readFixtureDatabase=promisify(execFile);
/** Output a pane prints before its agent starts; the agent only clears the visible screen, so this is the scrollback a switch must not lose. */
const earlierOutput='i=0; while [ "$i" -lt 120 ]; do echo EARLIER_OUTPUT_$i; i=$((i+1)); done';
/** What the multiplexer says about the pane the GUI shows: a byte lazysh wrote to it or a reflow would change `pane`, and a reconnect would change `clients`. */
export type PaneObservation={pane:string;clients:string;count:number};

/**
 * The shared fixture agent (`src-tauri/src/tmux_agent_session_agent.sh`, also driven by the Rust scripted session) running in a
 * real multiplexer pane of an owned SSH server, behind the real GUI. It logs every key its pane receives, so a byte nobody typed
 * and the Agent view did not send shows up there.
 */
export abstract class ReportingAgent {
  static readonly switcher='div[role="group"][aria-label="Session view"]';
  protected constructor(readonly gui:NativeGui,readonly ssh:SshFixture,readonly browser:Browser,readonly terminal:Awaited<ReturnType<Browser['$']>>) {}
  private promptTrace=emptyPromptTrace();
  private path(name:string) {return join(this.ssh.directory,name);}
  /** What the agent logged: READY, SUBMIT <prompt>, HOLD, HOLD_ENDED and the other events of the stand-in. */
  log() {return lines(this.path('agent.log'));}
  /** The code of every key the agent's pane received, one per line. */
  keys() {return lines(this.path('agent.log.keys'));}
  submitted() {return this.log().then(rows=>rows.filter(row=>row.startsWith('SUBMIT ')).map(row=>row.slice(7)));}
  /**
   * Asserts what the pane submitted. A mismatch names the key codes the pane received, so a dropped character shows
   * whether it never reached the pane (a code is missing) or reached it and was misread.
   */
  async expectSubmitted(expected:string[]) {
    const actual=await this.submitted();
    if(JSON.stringify(actual)===JSON.stringify(expected))return;
    const codes=(await this.keys().catch(()=>[] as string[])).filter(key=>/^\d{1,3}$/.test(key));
    throw new Error(`The pane submitted ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}; expected key codes ${expected.flatMap(text=>Array.from(text,character=>String(character.codePointAt(0)))).join(' ')}, pane received ${codes.slice(-64).join(' ')}, renderer ${JSON.stringify(this.promptTrace)}`);
  }
  /** Waits for the agent to log `row` and returns when it was seen, to the poll's resolution. */
  async waitFor(row:string) {
    try {await this.browser.waitUntil(async()=>(await this.log()).includes(row),{timeout:20_000,interval:20,timeoutMsg:`The agent did not log ${row}`});}
    catch(error) {
      // The stand-in logs key codes from this owned test pane, not the SSH key used to connect.
      try {
        const keys=await this.keys(),rows=await this.log();
        console.info('Owned reporting agent input state',JSON.stringify({
          keyCount:keys.length,recentKeyCodes:keys.slice(-64).filter(key=>/^\d{1,3}$/.test(key)),
          submittedCount:rows.filter(row=>row.startsWith('SUBMIT ')).length,
          readTimeout:{escape:rows.includes('READ_TIMEOUT escape'),other:rows.includes('READ_TIMEOUT other')},
          renderer:this.promptTrace,
        }));
      } catch { /* Keep the original wait failure if diagnostics fail. */ }
      throw error;
    }
    return Date.now();
  }
  /** Lets a `hold` turn finish. */
  release() {return writeFile(this.path('agent.log.release'),'');}
  /** Lets a `background hold` command or a `subagent hold` sub-agent finish. */
  end() {return writeFile(this.path('agent.log.end'),'');}
  abstract pane():Promise<PaneObservation>;
  /** Types into the visible terminal as a user does and presses Enter. */
  async type(text:string) {await this.terminal.click();await typeText(this.browser,`${text}\n`);}
  /** Capture only the synthetic prompt, never shell setup or connection input. */
  async typePrompt(text:string) {
    this.promptTrace=emptyPromptTrace();
    await this.browser.execute((receipt:PromptTrace)=>{
      const trace=window as PromptTraceWindow,controller=new AbortController();
      const internals=Reflect.get(window,'__TAURI_INTERNALS__');
      const writeUrl=internals?.convertFileSrc('write_stdin','ipc');
      const remember=(payload:unknown,route:PromptWrite['route'])=>{
        const data=(payload as {data?:unknown}|null)?.data;
        if(typeof data!=='string'||!data.length)return;
        // Keep printable synthetic prompt bytes separate from automatic terminal replies;
        // a reply burst must not consume the bounded prompt trace.
        if(data.length!==1||!/^[ -~\r\n]$/.test(data)){
          const bytes=new TextEncoder().encode(data).byteLength;
          receipt.protocol.writes++;receipt.protocol.bytes+=bytes;receipt.protocol.maxBytes=Math.max(receipt.protocol.maxBytes,bytes);
          return null;
        }
        if(receipt.writes.length>=64){receipt.truncated=true;return;}
        const write:PromptWrite={code:data.charCodeAt(0),route,outcome:route==='fetch'?'pending':'unobserved'};
        receipt.writes.push(write);
        return write;
      };
      const originalFetch=window.fetch;
      const observeFetch:typeof fetch=(resource,options)=>{
        const pending=originalFetch.call(window,resource,options);
        if(writeUrl&&resource===writeUrl&&typeof options?.body==='string'){
          try{
            const write=remember(JSON.parse(options.body),'fetch');
            if(write!==undefined)void pending.then(async response=>{
              const accepted=response.headers.get('Tauri-Response')==='ok';
              if(write)write.outcome=accepted?'accepted':'refused';
              if(!accepted){
                let cause:AdmissionFailure='other';
                try {
                  const value=await response.clone().json();
                  if(value?.kind==='backpressure'||value?.kind==='input_closed')cause=value.kind;
                }catch{/* No raw response or error is retained. */}
                if(write)write.cause=cause;
                else {receipt.protocol.refused++;if(cause==='backpressure')receipt.protocol.queueFull++;}
              }
            },()=>{if(write)write.outcome='fetch-failed';});
          }catch{ /* Ignore an unreadable observation without changing IPC. */ }
        }
        return pending;
      };
      window.fetch=observeFetch;
      const post=Reflect.get(window,'ipc');
      const originalPost=post?.postMessage;
      const observePost=(data:string)=>{
        try{
          const message=JSON.parse(data);
          if(message.cmd==='write_stdin')remember(message.payload,'post');
        }catch{ /* Ignore an unreadable observation without changing IPC. */ }
        return originalPost.call(post,data);
      };
      try{
        receipt.postObserved=typeof originalPost==='function'&&Reflect.set(post,'postMessage',observePost);
      }catch{ /* Fetch observation remains available. */ }
      trace.ownedPromptTrace={receipt,stop:()=>{
        controller.abort();
        if(window.fetch===observeFetch)window.fetch=originalFetch;
        if(receipt.postObserved&&post.postMessage===observePost)Reflect.set(post,'postMessage',originalPost);
      }};
      window.addEventListener('keydown',event=>{
        const code=event.key==='Enter'?13:event.key.length===1?event.key.codePointAt(0):undefined;
        if(code===undefined||receipt.keys.length>=64)return;
        receipt.keys.push({code,editor:event.target instanceof Element&&event.target.matches('.terminal-canvas .xterm-helper-textarea'),trusted:event.isTrusted});
      },{capture:true,signal:controller.signal});
    },this.promptTrace);
    try {await this.type(text);}
    finally {
      this.promptTrace=await this.browser.execute(()=>{
        const windowWithTrace=window as PromptTraceWindow,trace=windowWithTrace.ownedPromptTrace;
        trace?.stop();
        delete windowWithTrace.ownedPromptTrace;
        return trace?.receipt;
      }).catch(()=>undefined)??emptyPromptTrace();
    }
  }
  /** Copies the stand-in into the owned root; the multiplexer's pane runs it from there. */
  protected static async install(directory:string) {
    const script=join(directory,'agent.sh');
    await writeFile(script,await readFile(join(import.meta.dirname,'../src-tauri/src/tmux_agent_session_agent.sh')),{mode:0o700,flag:'wx'});
    return script;
  }
}

/** The stand-in in a real tmux pane. It runs the real companion's `ingest` hook with the pane's `TMUX_PANE`, so the Agent view binds to its conversation the way it does to a pane of the agent it stands in for: `claude`, `gemini` and `grok` write that agent's session file and report its path (`--reported-history`), `opencode` writes OpenCode 2.2's database under `XDG_DATA_HOME` and reports only its status, which the view matches to the database's session. */
export class TmuxReportingAgent extends ReportingAgent {
  private initialPane?:string;
  private constructor(gui:NativeGui,ssh:SshFixture,browser:Browser,terminal:ReportingAgent['terminal'],readonly name:string,private readonly flavour:Flavour) {super(gui,ssh,browser,terminal);}

  watchBinding() {
    if(!this.initialPane)return false;
    return this.browser.execute(watchNativeBinding,this.sessionId(),this.initialPane,flavours[this.flavour].agent).catch(()=>false);
  }

  private sessionId() {return this.flavour==='opencode'?opencodeSession:session;}

  finishBinding() {return this.browser.execute(finishNativeBinding).catch(()=>undefined);}

  /** Exit zero from ingest does not prove that the report names the pane followed by the GUI. */
  async reportBindingEvidence() {
    const id=this.sessionId();
    // Both IDs are fixed fixture values. Never include a report's title, transcript or path in runner output.
    const query=`SELECT event_count AS count,pane_id AS pane,server FROM sessions LEFT JOIN session_pane_server USING (agent,session_id) WHERE session_id='${id}' LIMIT 3`;
    const [pane,stored]=await Promise.all([
      this.ssh.tmux(['display-message','-p','-t',this.name,'#{pane_id}']).then(text=>text.trim(),()=>null),
      readFixtureDatabase('/usr/bin/sqlite3',['-readonly','-json',join(this.ssh.directory,'state/events.sqlite3'),query],
        {timeout:3000,maxBuffer:4096}).then(({stdout})=>JSON.parse(stdout||'[]') as {count:number;pane:string|null;server:string|null}[],()=>null),
    ]);
    if(!stored)return {store:'unreadable'};
    if(stored.length!==1)return {reportCount:stored.length};
    const [row]=stored;
    return {events:row.count,pane:!pane?'unavailable':!row.pane?'unreported':row.pane===pane?'matching':'different',
      server:!row.server?'unreported':row.server==='tmux:default'?'matching':'different'};
  }
  /** The tmux server's view of the pane the GUI shows. */
  async pane() {
    const [pane,clients]=await Promise.all([
      this.ssh.tmux(['display-message','-p','-t',this.name,'#{pane_id}:#{pane_pid}:#{pane_tty}:#{history_size}:#{cursor_x}:#{cursor_y}']),
      this.ssh.tmux(['list-clients','-F','#{client_pid}:#{client_tty}']),
    ]);
    return {pane,clients,count:await tmuxClients(this.ssh)};
  }

  /** `asClaude` runs the stand-in as a process named `claude`, which the guarded submit of a mirrored draft requires of the pane. */
  static async start(fixture:Fixture,flavour:Flavour='claude',launch=()=>NativeGui.start(),asClaude=false) {
    fixture.captureSafe=false;
    const {ssh,companion}=await ownedCompanionSsh(fixture,undefined,{tmux:process.env.LAZYSH_TEST_TMUX??true});
    const script=await this.install(ssh.directory);
    // A short command to type: the pane's shell replaces itself with the agent.
    const {transcript,report}=flavours[flavour];
    if(asClaude)await symlink('/bin/bash',join(ssh.directory,'claude'));
    await writeFile(join(ssh.directory,'launch.sh'),`d=$(dirname "$0")\n${earlierOutput}\nexec ${asClaude?'"$d/claude"':'bash'} '${script}' "$d/${transcript}" "$d/agent.log" '${companion}' "$d/state" ${report}\n`,{mode:0o700,flag:'wx'});
    await chmod(join(ssh.directory,'launch.sh'),0o700);
    const gui=fixture.gui=await launch();
    const name=`agent-${ssh.nonce.slice(0,12)}`;
    const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name});
    const agent=new TmuxReportingAgent(gui,ssh,browser,terminal,name,flavour);
    gui.stage='owned reporting agent launch';
    await agent.type(`exec bash ${ssh.directory}/launch.sh`);
    await agent.waitFor('READY');
    const [pane,history]=(await ssh.tmux(['display-message','-p','-t',name,'#{pane_id} #{history_size}'])).trim().split(' ');
    expect(pane).toMatch(/^%\d{1,31}$/);
    expect(Number(history)).toBeGreaterThan(0);
    agent.initialPane=pane;
    return agent;
  }
}

/** Every established connection to the owned server as its sshd sees it (port, the client's port, the socket's inode): a reconnect changes the row. */
async function sshConnections(port:number) {
  const address=`0100007F:${port.toString(16).toUpperCase().padStart(4,'0')}`;
  const rows=(await socketInventory()).split('\n').slice(1).map(row=>row.trim().split(/\s+/)).filter(fields=>fields[1]===address && fields[3]==='01');
  return rows.map(fields=>[fields[1],fields[2],fields[9]].join(' ')).sort();
}

/**
 * The stand-in in a real guarded Herdr pane, started under the name `claude` because Herdr detects an agent by its process. Herdr
 * links the conversation of the focused pane by the session that agent reports, which the transcript below answers to; the
 * stand-in reports its session to Herdr's own CLI; question cases also write the companion's real hook report to its default private XDG state.
 */
export class HerdrReportingAgent extends ReportingAgent {
  private constructor(gui:NativeGui,private readonly herdr:HerdrFixture,browser:Browser,terminal:ReportingAgent['terminal'],private readonly paneId:string) {super(gui,herdr.ssh,browser,terminal);}
  /** Herdr's view of the pane (its terminal, tab and scrollback length) and the server's SSH connections; the fixture's original receiver pane must stay empty. */
  async pane() {
    const info=JSON.parse(await this.herdr.run(['pane','get',this.paneId])).result.pane;
    await this.herdr.expectBytes(Buffer.alloc(0));
    const connections=await sshConnections(this.ssh.port);
    return {pane:[info.pane_id,info.terminal_id,info.tab_id,info.scroll.max_offset_from_bottom].join(':'),clients:connections.join('\n'),count:connections.length};
  }

  static async start(fixture:Fixture,managedBinary?:string,reportQuestions=false) {
    fixture.captureSafe=false;
    const tools=herdrTools();
    tools.sftp=true; // The reporting agent can receive file attachments over its owned SSH host.
    if(managedBinary)tools.herdrBinary=managedBinary;
    const herdr=await HerdrFixture.start(tools);fixture.ssh=herdr;
    const managed=managedBinary?await herdr.installManagedBinary(managedBinary):undefined;
    const {ssh}=herdr,directory=ssh.directory;
    const script=await this.install(directory);
    // Herdr resolves a reported Claude session in the agent's own home: `$HOME/.claude/projects/<folder>/<session>.jsonl`.
    const transcript=join(directory,'.claude','projects','-work-fixture',`${session}.jsonl`);
    await mkdir(dirname(transcript),{recursive:true,mode:0o700});
    await symlink('/bin/bash',join(directory,'bin','claude'));
    // The agent's tab is the focused one, so the attached client types into it and the Agent view follows it.
    const tab=JSON.parse(await herdr.run(['tab','create','--workspace',herdr.metadata().agent.workspaceId,'--cwd',directory,'--label','OWNED_AGENT','--focus'])).result;
    const pane:string=tab.root_pane.pane_id;
    // Output before the agent starts is the scrollback a switch must not lose; the agent only clears the visible screen.
    await herdr.run(['pane','run',pane,`${earlierOutput}; exec '${directory}/bin/claude' '${script}' '${transcript}' '${directory}/agent.log' '${directory}/bin/lazysh-agent' '${directory}/state/lazysh' ${reportQuestions?'report':'keys'}`]);
    // Herdr admits a session report only while it detects the agent, which it does a moment after the process starts.
    await vi.waitFor(async()=>{
      const agents:{pane_id:string;agent:string}[]=JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.agents;
      if(!agents.some(row=>row.pane_id===pane && row.agent==='claude'))throw new Error('Owned Claude stand-in was not detected');
    },{timeout:15_000,interval:100});
    await herdr.run(['pane','report-agent-session',pane,'--source','herdr:claude','--agent','claude','--agent-session-id',session]);
    const gui=fixture.gui=await NativeGui.start();
    const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'herdr',name:herdr.name,...(managed?{backend:'managed'}:{})});
    if(managed)await expectManagedHerdrClient(browser,herdr,managed);
    const agent=new HerdrReportingAgent(gui,herdr,browser,terminal,pane);
    await agent.waitFor('READY');
    return agent;
  }
}
