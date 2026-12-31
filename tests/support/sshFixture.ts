import {reportOwnedTeardownFailure,OwnedProcess, OUTPUT_LIMIT, identity, descendants, type OwnedPid} from './ownedProcess';
import {constants} from 'node:fs';
import {chmod, copyFile, cp, mkdir, mkdtemp, open, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {constants as osConstants, tmpdir, userInfo} from 'node:os';
import {basename, dirname, isAbsolute, join, normalize} from 'node:path';
import {createServer, connect} from 'node:net';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const moshLaunchRecord='bootstrap\n';

/** Failure-only receipt from the owned SSH dispatch log. The alert and file contents stay local. */
export async function moshStartupFailure(alert:string,directory:string) {
  const stage=/private Mosh startup receipt/i.test(alert)?'startup-capability':/selected display binding/i.test(alert)?'display-binding':undefined;
  if(!stage)return;
  let bootstrapAttempts:number|'unavailable'='unavailable';
  try {
    const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    const file=await open(join(directory,'mosh-bootstraps'),flags);
    try {
      const info=await file.stat();
      if(info.isFile() && info.size<=64) {
        const buffer=Buffer.alloc(65),{bytesRead}=await file.read(buffer);
        const count=bytesRead/moshLaunchRecord.length;
        if(bytesRead===info.size && Number.isInteger(count)
          && buffer.subarray(0,bytesRead).equals(Buffer.from(moshLaunchRecord.repeat(count))))bootstrapAttempts=count;
      }
    } finally {await file.close();}
  } catch { /* Preserve the original failure when the observation is unavailable. */ }
  return {stage,bootstrapAttempts};
}

export function receiverProbeErrors(text:string) {
  const flags={auth:/Permission denied|Authentication failed/i.test(text),key:/Load key|bad permissions|invalid format/i.test(text),
    hostkey:/Host key verification failed|REMOTE HOST IDENTIFICATION/i.test(text),pty:/PTY allocation|openpty|pseudo-terminal/i.test(text),
    channel:/channel [0-9]+:|session request failed|connection (?:closed|reset|refused)/i.test(text),
    shell:/shell request failed|Could not chdir|exec.*(?:shell|sh).*failed/i.test(text),
    fs:/No such file|Read-only file system|(?:open|stat|access|mkdir|chdir)[^\r\n]{0,160}: Permission denied/i.test(text),proc:/procfs|\/proc\/|proc mount/i.test(text),
    accountLocked:/account is locked/i.test(text),accountMissing:/Invalid user|(?:getpwnam|getpwuid)[^\r\n]{0,80}(?:failed|not found)/i.test(text),
    uidSwitch:/(?:setresuid|setresgid|seteuid|setegid|initgroups)[^\r\n]{0,80}(?:failed|Operation not permitted|Invalid argument)/i.test(text),
    authorizedKeyRead:/Could not open user[^\r\n]{0,160}authorized keys|auth_openkeyfile[^\r\n]{0,80}(?:failed|denied)/i.test(text),
    ownership:/Authentication refused|bad ownership or modes|safe_path[^\r\n]{0,80}(?:fatal|failed|unsafe)/i.test(text),
    sandbox:/sandbox[^\r\n]{0,80}(?:failed|denied|violation)|seccomp[^\r\n]{0,80}(?:failed|denied|violation|killed)/i.test(text),
    accountDenied:/PAM[^\r\n]{0,80}(?:denied|failure|error)|account[^\r\n]{0,80}(?:expired|denied)|not allowed because shell/i.test(text)};
  return {...flags,unknown:text.length>0 && !Object.values(flags).some(Boolean)};
}

// Failure-only metadata; never wait for or act on another SSH admission.
export async function reportOwnedSshPromptFailure(fixture:Pick<SshFixture,'prompt'|'daemon'>,control:OwnedProcess,observer:OwnedProcess,activeStreams:number) {
  const sample=async(child:OwnedProcess,prompt?:string)=>{
    let startup:{state:string;exitCode:number|null}={state:'unavailable',exitCode:null};
    let ownedLive:boolean|null=null,promptSeen:boolean|null=null;
    type OutputState='unavailable'|'empty'|'some'|'limit';
    let stdout:OutputState='unavailable',stderr:OutputState='unavailable';
    let errors:ReturnType<typeof receiverProbeErrors>|null=null;
    try {
      const value=await child.startupDiagnostic();
      if(['missing-launcher','launch-denied','launch-failed','early-exit','signaled','running','launch-unavailable'].includes(value.state) &&
        (value.exitCode===null || (Number.isInteger(value.exitCode)&&value.exitCode>=0&&value.exitCode<=255)))startup={state:value.state,exitCode:value.exitCode};
    } catch {/* Unavailable is not a healthy process. */}
    try{ownedLive=!!await child.liveIdentity();}catch{/* Preserve unknown ownership. */}
    const size=(text:string)=>text.length===0?'empty':text.length>=OUTPUT_LIMIT?'limit':'some';
    try{const text=child.stdout.slice(-OUTPUT_LIMIT);stdout=size(text);if(prompt!==undefined)promptSeen=text.includes(prompt);}catch{/* No captured text leaves this sample. */}
    try{const text=child.stderr.slice(-OUTPUT_LIMIT);stderr=size(text);errors=receiverProbeErrors(text);}catch{/* Unavailable is not an empty error stream. */}
    return {startup,ownedLive,stdout,promptSeen,stderr,errors};
  };
  try {
    const [first,second,daemon]=await Promise.all([sample(control,fixture.prompt),sample(observer,fixture.prompt),sample(fixture.daemon)]);
    const valid=Number.isSafeInteger(activeStreams)&&activeStreams>=0;
    console.error(JSON.stringify({scope:'ssh-prompt-admission',state:'sampled',activeStreams:valid?Math.min(activeStreams,8):null,
      activeStreamsCapped:valid?activeStreams>8:null,control:first,observer:second,daemon}));
  } catch {
    try{console.error(JSON.stringify({scope:'ssh-prompt-admission',state:'unavailable'}));}catch{/* Preserve the original prompt failure even if emission fails. */}
  }
}

export async function sshCommand(stage:string,program:string,args:string[],cwd?:string) {
  return new OwnedProcess(program,args,cwd).finish(stage,5000);
}
export async function availablePort() {
  const listener=createServer();
  await new Promise<void>((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
  const port=(listener.address() as {port:number}).port;
  await new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  return port;
}
export async function listening(port:number) {
  return new Promise<boolean>(resolve=>{
    const socket=connect({host:'127.0.0.1',port});
    const finish=(connected:boolean)=>{socket.destroy();resolve(connected);};
    socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));
    socket.setTimeout(500,()=>finish(false));
  });
}
async function retireDescendants(parent:OwnedPid,cleanSupervisorExit:boolean) {
  const owned=(await descendants(parent)).reverse();
  const same=async(item:OwnedPid)=>{const current=await identity(item.pid);return current?.start===item.start;};
  const alive=async(items:OwnedPid[])=>(await Promise.all(items.map(same))).some(Boolean);
  // A supervisor exits with its direct child's status, so killing a slow but clean server shutdown reads as a failure.
  const servers=cleanSupervisorExit?owned.filter(item=>item.parent===parent.pid):[];
  for(const signal of ['SIGTERM','SIGKILL'] as const) {
    for(const item of owned)if(await same(item)) {
      try{process.kill(item.pid,signal);}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
    }
    const sent=performance.now();
    while(performance.now()<sent+1000 && await alive(owned))await delay(10);
    if(signal==='SIGTERM')while(performance.now()<sent+5000 && await alive(servers))await delay(10);
  }
  if(await alive(owned))throw new Error('Owned SSH descendants survived teardown');
}
export async function stopOwnedTree(daemon:OwnedProcess,label:'SSH'|'Herdr'|'tmux'='SSH',cleanSupervisorExit=false) {
  let primary:unknown;
  let phase:'observe-root'|'retire-descendants'|'verify-supervisor-exit'='observe-root';
  let rootObserved=false;
  let identityAfterRetirement:'unobserved'|'matching-live'|'terminal'|'changed'|'missing'='unobserved';
  try {
    const root=await daemon.liveIdentity();
    if(!root)throw new Error(`Owned ${label} root identity unavailable`);
    rootObserved=true;
    phase='retire-descendants';
    await retireDescendants(root,cleanSupervisorExit);
    phase='verify-supervisor-exit';
    // The explicit mount supervisor exits cleanly when its owned child is
    // retired. A root missing before retirement still fails the check above.
    if((await daemon.liveIdentity())?.start!==root.start) {
      // Only a vanished or terminal original can be a supervisor awaiting its exit receipt.
      const current=await identity(root.pid);
      if(!current)identityAfterRetirement='missing';
      else if(current.start!==root.start || current.parent!==root.parent)identityAfterRetirement='changed';
      else identityAfterRetirement=['Z','X'].includes(current.state)?'terminal':'matching-live';
      const retiring=cleanSupervisorExit && (identityAfterRetirement==='missing' || identityAfterRetirement==='terminal');
      const exit=retiring && daemon.child.exitCode===null && daemon.child.signalCode===null
        ? await Promise.race([daemon.done,delay(1000,null,{ref:false})])
        : daemon.child.exitCode;
      if(!retiring || exit!==0)throw new Error(`Owned ${label} root identity lost`);
    }
  } catch(error){
    primary=error;
    const {exitCode,signalCode}=daemon.child;
    const exit=exitCode===0?'clean':exitCode!==null?'nonzero':signalCode!==null?'signaled':'unobserved';
    try{
      console.error('Owned tree pre-stop '+JSON.stringify({label,cleanSupervisorExit,exit,phase,rootObserved,identityAfterRetirement,
        exitCode:exitCode!==null && Number.isInteger(exitCode) && exitCode>=0 && exitCode<=255?exitCode:null,
        signal:signalCode && Object.hasOwn(osConstants.signals,signalCode)?signalCode:null}));
    }catch{/* Preserve the original failure. */}
  }
  try{await daemon.stop();}catch(error){primary??=error;}
  if(primary) {await reportOwnedTeardownFailure(daemon,label==='Herdr'?'herdr-stop':label==='tmux'?'tmux-stop':'ssh-stop');throw primary;}
}
// Retire a namespaced tool server, prove its owned processes are gone, then stop SSH.
export async function stopOwnedServer(ssh:SshFixture,server:OwnedProcess|undefined,label:'Herdr'|'tmux',survived:()=>Promise<boolean>) {
  let failure:unknown;
  try {
    if(server)await stopOwnedTree(server,label,true);
    if(await survived())throw new Error(label==='Herdr'?'Owned Herdr receiver survived teardown':'Owned tmux process survived teardown');
  } catch(error){failure??=error;}
  try{await ssh.stop();}catch(error){failure??=error;}
  if(failure)throw failure;
}
export type HerdrTools={herdrBinary:string;agentBinary:string;receiverBinary:string;sftp?:boolean};
// Shared tool fixtures keep XDG state and the tmux socket directory inside the owned fixture.
const toolDirectories=[['XDG_CONFIG_HOME','config'],['XDG_CACHE_HOME','cache'],['XDG_STATE_HOME','state'],['XDG_RUNTIME_DIR','runtime'],['TMUX_TMPDIR','tmux']] as const;
async function privateEnvironment(directory:string,path:string,children:readonly (readonly [string,string])[]) {
  const environment:NodeJS.ProcessEnv={HOME:directory,ZDOTDIR:directory,ENV:'/dev/null',BASH_ENV:'/dev/null',PATH:path,SHELL:'/bin/sh',TERM:'xterm-256color',LANG:'C.UTF-8'};
  for(const [key,child] of children) {const value=join(directory,child);await mkdir(value,{mode:0o700});environment[key]=value;}
  return environment;
}
async function installOwnedBinary(directory:string,name:string,binary:string) {
  if(!isAbsolute(binary) || !(await stat(binary)).isFile())throw new Error('Explicit current owned fixture binary required');
  const bin=join(directory,'bin');await mkdir(bin,{mode:0o700,recursive:true});
  await copyFile(binary,join(bin,name));await chmod(join(bin,name),0o700);
  return bin;
}
/** The release installer keeps bin/, libexec/ and the daemon together, so the whole install tree is copied; a bare copied binary cannot reach its full CLI. Returns its bin directory. */
async function installOwnedTree(directory:string,name:string,binary:string) {
  if(!isAbsolute(binary) || basename(binary)!==name || basename(dirname(binary))!=='bin' || !(await stat(binary)).isFile())throw new Error('Explicit current owned fixture install tree required');
  const root=join(directory,`${name}-install`);
  await cp(dirname(dirname(binary)),root,{recursive:true,verbatimSymlinks:true});
  return join(root,'bin');
}
const nssWrapperCandidates=['/usr/lib/x86_64-linux-gnu','/usr/lib/aarch64-linux-gnu','/usr/lib64','/usr/lib'].flatMap(dir=>['libnss_wrapper.so','libnss_wrapper.so.0'].map(name=>join(dir,name)));
async function nssWrapper() {
  const explicit=process.env.LAZYSH_TEST_NSS_WRAPPER;
  for(const candidate of explicit?[explicit]:nssWrapperCandidates)
    if(isAbsolute(candidate) && await stat(candidate).then(value=>value.isFile(),()=>false))return candidate;
  throw new Error('Owned password fixture requires nss_wrapper (Debian/Ubuntu: libnss-wrapper) or LAZYSH_TEST_NSS_WRAPPER');
}
/** Private passwd, group and shadow databases for this daemon only; returns its environment. */
async function passwordAccount(directory:string,username:string,password:string) {
  const hashing=new OwnedProcess('openssl',['passwd','-6','-stdin']);
  hashing.child.stdin!.end(password);
  const hash=(await hashing.finish('owned password hash',5000)).trim();
  if(!/^\$6\$[./A-Za-z0-9]+\$[./A-Za-z0-9]+$/.test(hash))throw new Error('Owned password hash invalid');
  const {uid,gid}=userInfo();
  const files={passwd:`${username}:x:${uid}:${gid}::${directory}:/bin/sh\n`,group:`${username}:x:${gid}:\n`,shadow:`${username}:${hash}:19000:0:99999:7:::\n`};
  for(const [name,text] of Object.entries(files))await writeFile(join(directory,`nss-${name}`),text,{mode:0o600,flag:'wx'});
  return {LD_PRELOAD:await nssWrapper(),NSS_WRAPPER_PASSWD:join(directory,'nss-passwd'),NSS_WRAPPER_GROUP:join(directory,'nss-group'),NSS_WRAPPER_SHADOW:join(directory,'nss-shadow')};
}
// Two actual native installation budgets, plus explicit SSH/UI setup and teardown.
export const companionFixtureBudget=2*240_000+120_000;
export class SshFixture {
  private stopped=false;
  readonly nonce:string;
  get prompt(){return `UI_PROMPT_${this.nonce}>`;}
  get expected(){return `SSH_${this.nonce}_END`;}
  get challenge(){return `printf 'SSH_%s_END\\n' '${this.nonce}'`;}
  readonly username=userInfo().username;
  private constructor(readonly directory:string,readonly port:number,readonly privateKey:string,readonly fingerprint:string,readonly daemon:OwnedProcess,nonce:string,readonly environment?:NodeJS.ProcessEnv,private readonly privateTtyGroup=false,private readonly toolNamespace?:string[]) {this.nonce=nonce;}
  herdrServer(args:string[]) {return this.namespacedServer('herdr',args);}
  tmuxServer(args:string[]) {return this.namespacedServer('tmux',args);}
  rmuxServer(args:string[]) {return this.namespacedServer('rmux',args);}
  /** The fixture's private copy of a pinned tool: a bare binary in bin/, or rmux's whole install tree. */
  ownedBinary(name:'herdr'|'tmux'|'rmux') {return name==='rmux'?join(this.directory,'rmux-install/bin/rmux'):join(this.directory,'bin',name);}
  /** Whether a process image is the fixture's private copy of the tool; rmux's launcher runs the libexec binary of its install tree. */
  ownsExecutable(name:'tmux'|'rmux',path:string) {return name==='rmux'?path.startsWith(join(this.directory,'rmux-install')+'/'):path===this.ownedBinary(name);}
  private namespacedServer(name:'herdr'|'tmux'|'rmux',args:string[]) {
    if(!this.toolNamespace || !this.environment)throw new Error(`Owned ${name==='herdr'?'Herdr':name} namespace required`);
    return new OwnedProcess('/usr/bin/bwrap',[...this.toolNamespace,'--',this.ownedBinary(name),...args],this.directory,this.environment);
  }
  /** Observe the system tmux of a `tmux:true` fixture through only its private socket directory. */
  tmux(args:string[],server='default') {
    if(this.toolNamespace || !this.environment?.TMUX_TMPDIR)throw new Error('Owned system tmux fixture required');
    return new OwnedProcess('tmux',['-L',server,...args],this.directory,this.environment).finish('owned tmux observation',5000);
  }
  /** Run the pinned Zellij of a `zellijBinary` fixture against its private runtime directory only. */
  zellij(args:string[]) {
    return this.zellijProcess(args).finish('owned Zellij observation',5000);
  }
  zellijProcess(args:string[]) {
    if(this.toolNamespace || !this.environment?.XDG_RUNTIME_DIR)throw new Error('Owned Zellij fixture required');
    return new OwnedProcess(join(this.directory,'bin','zellij'),args,this.directory,this.environment);
  }
  static async start(tools?:HerdrTools,options:{privateTtyGroup?:boolean;companion?:boolean;moshBinary?:string;observeMoshBootstraps?:boolean;sharedNavigation?:boolean;ownedReceiverRoot?:boolean;tmuxBinary?:string;rmuxBinary?:string;agentBinary?:string;tmux?:boolean|string;zellijBinary?:string;commands?:Readonly<Record<string,string>>;password?:string;log?:boolean;shellSeconds?:number;exec?:boolean;sftp?:boolean;tmuxSftp?:boolean;acceptEnv?:boolean;agent?:{binary:string;sdk:string}}={}) {
    if((options.password!==undefined || options.log || options.sftp || options.acceptEnv || options.agent) && (tools || options.privateTtyGroup || options.companion || options.moshBinary || options.tmux || options.tmuxBinary || options.rmuxBinary || options.zellijBinary || options.ownedReceiverRoot || options.sharedNavigation))throw new Error('Owned password, log, SFTP and agent fixtures must be the plain loopback sshd');
    if(options.password!==undefined && !/^[A-Za-z0-9]{12,64}$/.test(options.password))throw new Error('Owned fixture password must be 12-64 ASCII letters or digits');
    // The companion reads Chat transcripts for a tmux display; it is only ever added beside the pinned tmux.
    if(options.agentBinary!==undefined && !options.tmuxBinary)throw new Error('Owned agent binary requires the pinned tmux fixture');
    if(options.tmuxSftp && (!options.tmuxBinary || !options.agentBinary || !options.privateTtyGroup || tools || options.companion || options.moshBinary || options.sharedNavigation || options.ownedReceiverRoot || options.sftp))throw new Error('Owned tmux SFTP requires the isolated pinned tmux fixture with a companion');
    if(options.tmux && options.tmuxBinary)throw new Error('Owned tmux fixture uses either the system or a pinned tmux');
    if(options.commands && (!options.tmux || Object.keys(options.commands).some(name=>!/^[a-z][a-z0-9-]*$/.test(name))))throw new Error('Owned command stand-ins need the system tmux fixture and plain lowercase names');
    if(options.rmuxBinary && (options.tmux || options.tmuxBinary || options.zellijBinary))throw new Error('Owned rmux needs its own fixture');
    // The system tmux may share the companion's owned root, so an agent pane can report to the companion over the same SSH server.
    if((options.tmux || options.tmuxBinary || options.rmuxBinary || options.zellijBinary) && (tools || options.privateTtyGroup!==true || (options.companion && !options.tmux) || options.moshBinary || options.sharedNavigation || options.ownedReceiverRoot))throw new Error('Owned tmux and Zellij require their isolated private namespace fixture');
    if(options.ownedReceiverRoot && (options.privateTtyGroup!==true || tools || options.companion || options.moshBinary || options.sharedNavigation))throw new Error('Owned receiver root requires its isolated private TTY fixture');
    // A namespaced companion validates its private state ancestors, which an unmapped host root fails.
    // The pinned tmux fixture only gets this root when it also carries the companion; without it, it keeps the host root view.
    const ownedRoot=!!tools || options.ownedReceiverRoot===true || (options.companion===true && options.privateTtyGroup===true) || (!!options.tmuxBinary && options.agentBinary!==undefined);
    if(options.sharedNavigation && (!tools || options.moshBinary || options.companion))throw new Error('Shared navigation requires its closed SSH Herdr fixture');
    if(options.observeMoshBootstraps && !options.moshBinary)throw new Error('Mosh bootstrap observation requires its owned binary');
    if(process.platform!=='linux')throw new Error('Owned SSH host fixture requires Linux');
    if(options.moshBinary && (options.companion || !options.privateTtyGroup))throw new Error('Mosh fixture requires its own private namespace');
    if(tools && options.companion)throw new Error('Companion installation requires a fixture without preinstalled tools');
    // tmux socket paths must stay below the Unix socket path limit.
    const directory=await mkdtemp(join(tools||options.companion||options.tmuxBinary||options.tmux||options.zellijBinary||options.rmuxBinary?'/tmp':tmpdir(),tools?'lazysh-h-':'lazysh-android-ssh-'));
    let daemon:OwnedProcess|undefined;
    try {
      await chmod(directory,0o700);
      for(const name of ['host','user'])await sshCommand('ephemeral key generation','ssh-keygen',['-q','-t','ed25519','-N','','-f',join(directory,name)]);
      const privateKey=await readFile(join(directory,'user'),'utf8');
      await writeFile(join(directory,'authorized_keys'),await readFile(join(directory,'user.pub')),{mode:0o600});
      const fingerprint=(await sshCommand('host fingerprint','ssh-keygen',['-l','-E','sha256','-f',join(directory,'host.pub')])).trim().split(/\s+/)[1];
      if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))throw new Error('Invalid owned fingerprint');
      const username=userInfo().username;
      if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(username))throw new Error('Unsupported owned SSH username');
      const port=await availablePort();
      const sshd=(await sshCommand('locate sshd','sh',['-c','command -v sshd'])).trim();
      if(!sshd.startsWith('/'))throw new Error('Owned sshd unavailable');
      // No untrusted configuration interpolation; generated private paths are plain tokens.
      if(/[\s"\\]/.test(directory))throw new Error('Unsupported owned fixture directory');
      const nonce=randomUUID().replaceAll('-','');
      const prompt=`UI_PROMPT_${nonce}> `;
      let environment:NodeJS.ProcessEnv|undefined;
      let subsystem:string|undefined;
      // `tmux:'/path'` keeps the system-tmux layout (a private socket directory the test observes) but runs that binary on both sides.
      const systemPath=typeof options.tmux==='string'?await installOwnedBinary(directory,'tmux',options.tmux)+':/usr/bin:/bin':'/usr/bin:/bin';
      if(options.companion || options.moshBinary || options.sftp || options.tmuxSftp || tools?.sftp) {
        for(const candidate of ['/usr/lib/openssh/sftp-server','/usr/lib/ssh/sftp-server']) {
          if(await stat(candidate).then(value=>value.isFile()).catch(()=>false)){subsystem=candidate;break;}
        }
        if(!subsystem)throw new Error('Owned file-transfer fixture requires installed OpenSSH SFTP server');
      }
      if(options.companion || options.moshBinary) {
        if(!tools)environment=await privateEnvironment(directory,systemPath,[['XDG_CONFIG_HOME','config'],['XDG_DATA_HOME','data'],['XDG_CACHE_HOME','cache'],['LAZYSH_STATE_DIR','state'],['XDG_RUNTIME_DIR','runtime'],...(options.tmux?[['TMUX_TMPDIR','tmux'] as const]:[])]);
      }
      // A release published mid-run must not replace the companion under test: a snapshot's due check installs it by default.
      if(options.companion)await writeFile(join(directory,'state','auto-update.json'),'{"schemaVersion":1,"revision":1,"policy":"off"}',{mode:0o600,flag:'wx'});
      if(tools) {
        let bin='';
        for(const [name,binary] of [['herdr',tools.herdrBinary],['lazysh-agent',tools.agentBinary],['owned-terminal-receiver',tools.receiverBinary]])bin=await installOwnedBinary(directory,name,binary);
        environment=await privateEnvironment(directory,bin+':/usr/bin:/bin',toolDirectories);
      }
      if(options.tmuxBinary) {
        const bin=await installOwnedBinary(directory,'tmux',options.tmuxBinary);
        if(options.agentBinary)await installOwnedBinary(directory,'lazysh-agent',options.agentBinary);
        environment=await privateEnvironment(directory,bin+':/usr/bin:/bin',toolDirectories);
      }
      if(options.rmuxBinary)environment=await privateEnvironment(directory,await installOwnedTree(directory,'rmux',options.rmuxBinary)+':/usr/bin:/bin',[...toolDirectories,['RMUX_TMPDIR','rmux']]);
      // A private socket directory keeps every system tmux command away from the account's own servers.
      if(options.tmux && !options.companion)environment=await privateEnvironment(directory,systemPath,[['TMUX_TMPDIR','tmux']]);
      if(options.commands) {
        const bin=join(directory,'bin');await mkdir(bin,{mode:0o700,recursive:true});
        for(const [name,script] of Object.entries(options.commands))await writeFile(join(bin,name),script,{mode:0o700,flag:'wx'});
        environment!.PATH=`${bin}:${environment!.PATH}`;
      }
      // A pinned Zellij keeps its sockets and cache in the owned directory; a plain layout avoids loading its bar plugins.
      if(options.zellijBinary) {
        environment=await privateEnvironment(directory,await installOwnedBinary(directory,'zellij',options.zellijBinary)+':/usr/bin:/bin',[...toolDirectories.filter(([key])=>key!=='TMUX_TMPDIR'),['TMPDIR','tmp']]);
        const zellij=join(directory,'config','zellij');await mkdir(join(zellij,'layouts'),{recursive:true,mode:0o700});
        // Without this Zellij 0.45.1 looks for ~/.config/zellij, finds none and opens its first-run wizard over the shell, which swallows typed input.
        environment.ZELLIJ_CONFIG_DIR=zellij;
        await writeFile(join(zellij,'layouts','plain.kdl'),'layout { pane; }\n',{mode:0o600});
        await writeFile(join(zellij,'config.kdl'),'show_release_notes false\nshow_startup_tips false\ndefault_layout "plain"\n',{mode:0o600});
      }
      // The host's installed Android SDK and the current companion, as `lazysh-agent devices` finds them over an exec channel.
      if(options.agent) {
        if(!/^\/[^\s"\\]+$/.test(options.agent.sdk))throw new Error('Unsupported owned Android SDK path');
        environment=await privateEnvironment(directory,await installOwnedBinary(directory,'lazysh-agent',options.agent.binary)+':/usr/bin:/bin',[]);
        environment.ANDROID_HOME=options.agent.sdk;
      }
      if(options.moshBinary)environment!.PATH=await installOwnedBinary(directory,'mosh-server',options.moshBinary)+':/usr/bin:/bin';
      if(options.observeMoshBootstraps)await writeFile(join(directory,'mosh-bootstraps'),'',{mode:0o600,flag:'wx'});
      const observeBootstrap=options.observeMoshBootstraps?`case "$SSH_ORIGINAL_COMMAND" in "'mosh-server' new "*|"sh -c 'exec 3>&1; exec "*) printf 'bootstrap\\n' >> ${directory}/mosh-bootstraps;; esac; `:'';
      // Long-lived UI owners share the existing bounded 600s host fixture budget.
      const commandSeconds=options.shellSeconds ?? (options.companion || options.sharedNavigation || options.ownedReceiverRoot || options.tmuxBinary || options.rmuxBinary?companionFixtureBudget/1000:90);
      // nss_wrapper gives the unprivileged sshd a private account with a password hash,
      // so password login never reads or needs the runner's real account database.
      const accounts=options.password===undefined?undefined:await passwordAccount(directory,username,options.password);
      const log=options.log?join(directory,'sshd.log'):undefined;
      const config=join(directory,'sshd_config');
      await writeFile(config,[`ListenAddress 127.0.0.1`,`Port ${port}`,`HostKey ${directory}/host`,
        `AuthorizedKeysFile ${directory}/authorized_keys`,`PidFile ${directory}/sshd.pid`,
        `AllowUsers ${username}`,'PermitUserRC no','PrintMotd no','PrintLastLog no',`PasswordAuthentication ${accounts?'yes':'no'}`,'KbdInteractiveAuthentication no','UsePAM no','StrictModes no',`LogLevel ${log?'DEBUG1':'ERROR'}`,...(options.acceptEnv?['AcceptEnv LANG LC_*']:[]),
        environment?`SetEnv ${Object.entries(environment).map(([key,value])=>`${key}=${value}`).join(' ')}`:`SetEnv HOME=${directory} ZDOTDIR=${directory} ENV=${directory}/no-profile BASH_ENV=${directory}/no-profile PATH=/usr/bin:/bin`,
        ...(subsystem?[`Subsystem sftp ${subsystem}`,`ForceCommand cd ${directory} && if test "$SSH_ORIGINAL_COMMAND" = '${subsystem}'; then exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s ${subsystem} -d ${directory}; elif test -n "$SSH_ORIGINAL_COMMAND"; then ${observeBootstrap}exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s /bin/sh -c "$SSH_ORIGINAL_COMMAND"; else exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s /usr/bin/env 'PS1=${prompt}' /bin/sh -i; fi`]:[
        (environment || options.exec)?`ForceCommand cd ${directory} && if test -n "$SSH_ORIGINAL_COMMAND"; then exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s /bin/sh -c "$SSH_ORIGINAL_COMMAND"; else exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s /usr/bin/env 'PS1=${prompt}' /bin/sh -i; fi`:`ForceCommand cd ${directory} && exec /usr/bin/timeout --kill-after=1s ${commandSeconds}s /usr/bin/env 'PS1=${prompt}' /bin/sh -i`]),
        `Banner none`,''].join('\n'),{mode:0o600});
      const arguments_=['-D','-e','-f',config,...(log?['-E',log]:[])];
      const privateTtyGroup=options.privateTtyGroup===true || !!tools;
      let toolNamespace:string[]|undefined;
      if(privateTtyGroup) {
        // An unprivileged user namespace maps only our primary group. OpenSSH
        // otherwise chowns its PTY to the host's unmapped tty group and rejects it.
        // Change only this daemon's read-only NSS view; never the host group file.
        const groupSource='/etc/group';
        if((await stat(groupSource)).size>65_536)throw new Error('Owned namespace group file exceeds its bound');
        const groups=(await readFile(groupSource,'utf8')).split('\n');
        const tty=groups.map((row,index)=>row.startsWith('tty:')?index:-1).filter(index=>index>=0);
        if(tty.length!==1)throw new Error('Owned namespace requires one tty group entry');
        const fields=groups[tty[0]].split(':');
        if(fields.length!==4 || !/^\d+$/.test(fields[2]))throw new Error('Owned namespace tty group is invalid');
        fields[2]=String(userInfo().gid);groups[tty[0]]=fields.join(':');
        const groupFile=join(directory,'namespace-group');
        await writeFile(groupFile,groups.join('\n'),{mode:0o600,flag:'wx'});
        let mounts=['--dev-bind','/','/'];
        if(ownedRoot) {
          // Host root is unmapped in this user namespace; give the receiver/companion
          // an owned root rather than weakening its state-ancestor checks.
          const root=join(directory,'namespace-root');await mkdir(root,{mode:0o700});
          mounts=['--bind',root,'/','--dev-bind','/dev','/dev','--dir','/tmp','--bind',directory,directory];
          for(const system of ['/usr','/etc','/bin','/sbin','/lib','/lib64']) {
            if(await stat(system).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))
              mounts.push('--ro-bind',system,system);
          }
          // sshd chdirs to the NSS account home before ForceCommand, regardless
          // of SetEnv HOME. Bind only our owned directory at that private path.
          const accountHome=userInfo().homedir;
          if(!isAbsolute(accountHome) || normalize(accountHome)!==accountHome || accountHome==='/' || /[\x00-\x1f\x7f]/.test(accountHome)
            || [directory,'/usr','/etc','/bin','/sbin','/lib','/lib64','/dev','/proc','/tmp'].some(path=>
              path===accountHome || path.startsWith(accountHome+'/') || accountHome.startsWith(path+'/')))
            throw new Error('Unsupported owned SSH account home');
          mounts.push('--bind',directory,accountHome);
        }
        const namespace=['--die-with-parent','--unshare-user',...mounts,'--ro-bind',groupFile,groupSource];
        // Herdr shares this owned filesystem while retaining Bun's PID/network
        // namespace, so receiver PID/start records remain directly verifiable.
        if(tools)toolNamespace=[...namespace,'--proc','/proc'];
        // tmux keeps the host root view, including the host /proc, so pane PIDs stay directly verifiable; with the companion it
        // shares the owned root instead (the same PID namespace, so PIDs stay host PIDs), which the companion's ancestor checks need.
        else if(options.tmuxBinary || options.rmuxBinary)toolNamespace=ownedRoot?[...namespace,'--proc','/proc']:namespace;
        // System tmux daemonizes out of the SSH tree; unlike the pinned tmuxBinary server, it lives
        // in sshd's private PID namespace, so retiring sshd also retires that server.
        daemon=new OwnedProcess('/usr/bin/bwrap',[...namespace,...(options.moshBinary||options.tmux||options.zellijBinary?['--unshare-pid','--proc','/proc']:ownedRoot?['--proc','/proc']:[]),'--',sshd,...arguments_]);
      } else daemon=new OwnedProcess(sshd,arguments_,undefined,accounts?{...process.env,...accounts}:process.env);
      if(!await daemon.liveIdentity())throw new Error(`Owned SSH root identity unavailable; startup=${JSON.stringify(await daemon.startupDiagnostic())}`);
      const fixture=new SshFixture(directory,port,privateKey,fingerprint,daemon,nonce,environment,privateTtyGroup,toolNamespace);
      const deadline=performance.now()+3000;
      while(!await listening(port)) {
        if(daemon.child.exitCode!==null || performance.now()>=deadline)throw new Error(`Owned sshd not ready; startup=${JSON.stringify(await daemon.startupDiagnostic())}`);
        await delay(10);
      }
      // sshd logs the bare readiness connect asynchronously; wait for it so a later log offset cannot count it.
      while(log && !/Connection from /.test(await readFile(log,'utf8').catch(()=>''))) {
        if(daemon.child.exitCode!==null || performance.now()>=deadline+3000)throw new Error('Owned sshd readiness probe was not logged');
        await delay(10);
      }
      return fixture;
    } catch(error) {
      try{if(daemon)await stopOwnedTree(daemon,'SSH',options.privateTtyGroup===true || !!tools);}catch{console.error('Owned SSH startup cleanup failed');}
      try{await rm(directory,{recursive:true,force:true});}catch{console.error('Owned SSH startup directory cleanup failed');}
      throw error;
    }
  }
  private async keyOptions(identity=true,port=this.port) {
    // A later launch must not truncate a trust file another client is reading.
    const known=join(this.directory,`known_hosts-${randomUUID()}`);
    await writeFile(known,`[127.0.0.1]:${port} ${await readFile(join(this.directory,'host.pub'),'utf8')}`,{mode:0o600,flag:'wx'});
    return ['-F','/dev/null','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','IdentityAgent=none',
      '-o','StrictHostKeyChecking=yes','-o',`UserKnownHostsFile=${known}`,'-o','GlobalKnownHostsFile=/dev/null',
      ...(identity?['-i',join(this.directory,'user')]:['-o','IdentityFile=none'])];
  }
  async client(identity=true,remoteCommand?:string,port=this.port,extraOptions:string[]=[]) {
    return new OwnedProcess('ssh',[remoteCommand===undefined?'-tt':'-T','-p',String(port),...await this.keyOptions(identity,port),...extraOptions,`${this.username}@127.0.0.1`,...(remoteCommand===undefined?[]:[remoteCommand])]);
  }
  async sftp() {
    return new OwnedProcess('sftp',['-b','-','-P',String(this.port),...await this.keyOptions(),`${this.username}@127.0.0.1`]);
  }
  private retired:Promise<void>|undefined;
  /** Retire sshd and every remote session and client it owns, keeping the fixture directory. */
  retire() {return this.retired??=stopOwnedTree(this.daemon,'SSH',this.privateTtyGroup);}
  async stop() {
    if(this.stopped)return;
    let primary:unknown;
    try {await this.retire();if(await listening(this.port))throw new Error('Owned SSH listener survived teardown');}
    catch(error){primary=error;}
    try{await rm(this.directory,{recursive:true,force:true});}catch(error){primary??=error;}
    if(primary)throw primary;
    this.stopped=true;
  }
}
