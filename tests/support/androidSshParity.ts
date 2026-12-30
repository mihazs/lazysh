import {createServer,type Server} from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import {createSocket} from 'node:dgram';
import {createWriteStream} from 'node:fs';
import {appendFile,chmod,copyFile,mkdir,mkdtemp,readdir,readFile,readlink,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {SshFixture,OwnedProcess,listening,androidSshCleanup,nativeReportCases,ownedDeviceCleanup,ownedEmulator,ownedSoftwareKeyboard,retainLaneReport} from './androidSsh';
import {descendants,identity,sameIdentity} from './ownedProcess';
import {availablePort,sshCommand} from './sshFixture';
import {writeFilesFixture} from './androidFilesFixture';
import {setTimeout as delay} from 'node:timers/promises';
import {ShareService} from './androidShare';

/** The owned parity instrumentation cases (#985, #986, #1642, #1738), run together in one Gradle invocation; the last needs no SSH, only the host's share service. */
export const sshParityCases=[
  'ownedSshPasswordLoginThroughRealUi',
  'ownedSshEncryptedKeyLoginThroughRealUi',
  'ownedSshRotatedHostKeyRefusedThroughRealUi',
  'ownedSshBastionRouteThroughRealUi',
  'ownedSshAgentForwardingThroughRealUi',
  'ownedSshPreviewForwardsAndTearsDownThroughRealUi',
  'ownedSshFilesAndRepositoryReviewThroughRealUi',
  'ownedSshClipboardAndLinksReachTheSystemThroughRealUi',
  'ownedSshAutoFallsBackToSshThroughRealUi',
  'ownedSshForcedEternalTerminalThroughRealUi',
  'ownedSshMoshCustomServerPathAndPortRangeThroughRealUi',
  'ownedSshClientEnvironmentThroughRealUi',
  'ownedSshDevicePanelCapturesTheOwnedEmulatorThroughRealUi',
  'ownedSshTerminalSelectionCopyReachesTheSystemClipboardThroughRealUi',
  'ownedShareServiceThroughRealUi',
  'ownedSshImportsKeyFileThroughDocumentPickerAndLogsIn',
  'ownedSshRefusesPublicKeysBeforeAnyAuthentication',
  'ownedSshGeneratesKeyCopiesPublicKeyAndLogsIn',
  'ownedSshUsageViewsAndHostSettingsThroughRealUi',
] as const;
const nativeClass='app.lazysh.client.NativeWorkspaceTest';
const caseNames:readonly string[]=sshParityCases;

/**
 * Follows the instrumentation runner's `TestRunner` logcat lines (`started: name(class)`, `finished: name(class)`), so the one
 * Gradle deadline can name the case that was running and every case reports its duration. Only fixed case names are kept.
 */
export class ParityProgress {
  private running?:{name:string;start:number};
  private pending='';
  readonly durations=new Map<string,number>();
  constructor(private readonly now:()=>number=()=>performance.now()) {}
  push(text:string) {
    const lines=(this.pending+text).split('\n');
    this.pending=lines.pop()!;
    for(const line of lines) {
      const [,event,name]=/TestRunner.*?\b(started|finished): (\w+)\(app\.lazysh\.client\.NativeWorkspaceTest\)/.exec(line)??[];
      if(!caseNames.includes(name))continue;
      if(event==='started')this.running={name,start:this.now()};
      else if(this.running?.name===name){this.durations.set(name,this.now()-this.running.start);this.running=undefined;}
    }
  }
  /** Where a failed or timed-out run stood: the running case and how long it had run. */
  stalled() {
    const now=this.now();
    return this.running?`stage ${this.running.name} had run ${Math.round((now-this.running.start)/1000)} s`:'no parity case was running';
  }
  summary() {
    return [...this.durations].map(([name,ms])=>`${name} ${(ms/1000).toFixed(1)} s`).join('\n')||'no parity case finished';
  }
}
type ParityServer='primary'|'bastion'|'rotated'|'preview'|'files'|'devices';
/** The password sshds every case shares; the preview, files and devices sshds run commands and are started apart. */
const servers:readonly ParityServer[]=['primary','bastion','rotated'];
const observed:readonly ParityServer[]=[...servers,'preview','files','devices'];

/** Closed facts from an owned sshd DEBUG1 log; no raw log text leaves this function. */
export function sshdLogFacts(text:string) {
  const lines=text.split('\n');
  const count=(pattern:RegExp)=>lines.filter(line=>pattern.test(line)).length;
  const captured=(pattern:RegExp)=>lines.flatMap(line=>{const value=pattern.exec(line)?.[1];return value===undefined?[]:[value];});
  return {
    connections:count(/Connection from 127\.0\.0\.1 port [0-9]+ on 127\.0\.0\.1 port [0-9]+/),
    userauthRequests:count(/userauth-request for user /),
    acceptedPassword:count(/Accepted password for /),
    failedPassword:count(/Failed password for /),
    acceptedPublickey:captured(/Accepted publickey for \S+ from 127\.0\.0\.1 port [0-9]+ ssh2: \S+ (SHA256:[A-Za-z0-9+/]{43})/),
    sftpSubsystems:count(/subsystem: exec\(\)/),
    execRequests:count(/session_input_channel_req: session [0-9]+ req exec/),
    directTcpipTargets:captured(/direct_tcpip: originator \S+ port [0-9]+, target 127\.0\.0\.1 port ([0-9]+)/).map(Number),
  };
}

const ed25519PublicKey=/^ssh-ed25519 [A-Za-z0-9+/]{68}( [!-~]{1,64})?$/;
/** Appends one generated Ed25519 public key to the primary sshd's authorized keys; the fingerprint is `ssh-keygen -l`'s, not the app's. */
async function authorizeKey(directory:string,publicKey:unknown) {
  if(typeof publicKey!=='string' || !ed25519PublicKey.test(publicKey))throw new Error('key');
  const probe=await mkdtemp(join(tmpdir(),'lazysh-parity-pub-'));
  try {
    const file=join(probe,'key.pub');
    await writeFile(file,publicKey+'\n',{mode:0o600});
    const fingerprint=(await sshCommand('owned authorized key fingerprint','ssh-keygen',['-l','-E','sha256','-f',file])).trim().split(/\s+/)[1];
    if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))throw new Error('key');
    await appendFile(join(directory,'authorized_keys'),publicKey+'\n');
    return {fingerprint};
  } finally {await rm(probe,{recursive:true,force:true});}
}

/** Requires every parity case to have run exactly once and passed, so a filtered or skipped case cannot count. */
export function validateSshParityReport(text:string) {
  const {cases,failed}=nativeReportCases(text);
  const names=cases.map(item=>item.className===nativeClass?item.name:undefined).sort();
  if(failed || JSON.stringify(names)!==JSON.stringify([...sshParityCases].sort()))
    throw new Error('Owned SSH parity native cases did not each pass exactly once');
  return names.length;
}

type Fixtures={primary:SshFixture;bastion:SshFixture;rotated:SshFixture;preview?:SshFixture;files?:SshFixture;devices?:SshFixture};
type PreviewFacts={requests:number;iframeLoads:number};
export type Control={reply:(request:unknown)=>Promise<Record<string,unknown>>};
/** A control channel that answers only requests carrying `nonce`, each with the closed reply of one named action. */
export function nonceControl(nonce:string,actions:Record<string,()=>Record<string,unknown>|Promise<Record<string,unknown>>>):Control {
  return {reply:async request=>{
    if(!request || typeof request!=='object')throw new Error('request');
    const {nonce:owner,action}=request as Record<string,unknown>;
    if(owner!==nonce)throw new Error('nonce');
    if(typeof action!=='string' || !Object.hasOwn(actions,action))throw new Error('action');
    return actions[action]();
  }};
}
/**
 * The instrumentation's only host channel. Requests carry the case nonce and one closed
 * action; replies are closed facts. `rotate` points the pinned device port at a second sshd;
 * `authorize` installs one app-generated Ed25519 public key on the primary sshd.
 */
export function parityControl(fixtures:Fixtures,nonce:string,rotate:()=>Promise<void>,listener?:{seen:PreviewFacts},etSessions:()=>Promise<number>=async()=>0,mosh:()=>Promise<Record<string,unknown>>=async()=>({}),share?:Pick<ShareService,'facts'|'open'>,usage?:(step:unknown)=>Promise<Record<string,unknown>>):Control {
  const marks=new Map<ParityServer,number>(observed.map(name=>[name,0]));
  const log=(name:ParityServer)=>{const fixture=fixtures[name];if(!fixture)throw new Error('server');return readFile(join(fixture.directory,'sshd.log'));};
  const mark=async(name:ParityServer)=>{marks.set(name,(await log(name)).length);};
  return {reply:async request=>{
    if(!request || typeof request!=='object')throw new Error('request');
    const {nonce:owner,action,server,url,publicKey,step}=request as Record<string,unknown>;
    if(owner!==nonce)throw new Error('nonce');
    const name=observed.find(value=>value===server);
    if(action==='mark' && name){await mark(name);return {};}
    if(action==='observe' && name)return sshdLogFacts((await log(name)).subarray(marks.get(name)).toString('utf8'));
    if(action==='rotate'){await rotate();await mark('rotated');return {};}
    if(action==='preview' && listener)return {...listener.seen};
    if(action==='et')return {sessions:await etSessions()};
    if(action==='mosh')return mosh();
    if(action==='share' && share)return share.facts();
    if(action==='usage' && usage)return usage(step);
    if(action==='open' && share)return share.open(url);
    if(action==='authorize')return authorizeKey(fixtures.primary.directory,publicKey);
    throw new Error('action');
  }};
}

/** An HTTP listener on the sshd host that stands in for a development server and counts what reaches it. */
export async function previewListener(proof:string) {
  const seen:PreviewFacts={requests:0,iframeLoads:0};
  const server=createHttpServer((request,response)=>{
    seen.requests++;
    // Only a WebView iframe navigation sends this; the instrumentation's raw socket does not.
    if(request.headers['sec-fetch-dest']==='iframe')seen.iframeLoads++;
    response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
    response.end(`<!doctype html><title>${proof}</title><h1>${proof}</h1>`);
  });
  await new Promise<void>((resolve_,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve_);});
  return {server,port:(server.address() as {port:number}).port,seen};
}

export async function listen(control:Control) {
  const server=createServer(socket=>{
    let buffer='';
    socket.setEncoding('utf8');
    socket.setTimeout(30_000,()=>socket.destroy());
    socket.on('error',()=>{});
    socket.on('data',chunk=>{
      buffer+=chunk;
      if(buffer.length>8192){socket.destroy();return;}
      const end=buffer.indexOf('\n');
      if(end<0)return;
      socket.pause();
      let request:unknown;
      try{request=JSON.parse(buffer.slice(0,end));}catch{request=undefined;}
      control.reply(request).then(value=>({ok:true,...value}),(error:unknown)=>({ok:false,error:error instanceof Error && /^[a-z]{1,16}$/.test(error.message)?error.message:'failed'}))
        .then(reply=>{socket.end(JSON.stringify(reply)+'\n');socket.resume();});
    });
  });
  await new Promise<void>((resolve_,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve_);});
  return {server,port:(server.address() as {port:number}).port};
}
export const close=(server:Server)=>new Promise<void>((resolve_,reject)=>{server.close(error=>error?reject(error):resolve_());(server as {closeAllConnections?:()=>void}).closeAllConnections?.();});

/** A passphrase-encrypted copy of the primary user key, as `ssh-keygen -p` writes it. */
async function encryptedIdentity(primary:SshFixture,passphrase:string) {
  const directory=await mkdtemp(join(tmpdir(),'lazysh-parity-key-'));
  try {
    const key=join(directory,'id_ed25519');
    await copyFile(join(primary.directory,'user'),key);await chmod(key,0o600);
    await sshCommand('owned identity encryption','ssh-keygen',['-q','-p','-P','','-N',passphrase,'-f',key]);
    const encrypted=await readFile(key,'utf8');
    if(encrypted===primary.privateKey || !encrypted.includes('OPENSSH PRIVATE KEY'))throw new Error('Owned identity was not re-encrypted');
    return encrypted;
  } finally {await rm(directory,{recursive:true,force:true});}
}

const etLogTerminals=/RUNNING TERMINAL/g;
/** Counts the terminals an etserver log says it started, so a case can tell ET from an SSH fallback. */
export const etTerminalCount=(log:string)=>log.match(etLogTerminals)?.length??0;

/**
 * The pinned official etserver on loopback. It shares the transport sshd's private HOME and
 * runtime directory, so the etterminal that sshd runs finds the server's id/passkey FIFO.
 */
export async function startOwnedEt(ssh:SshFixture,server:string) {
  if(!ssh.environment)throw new Error('Owned ET requires the exec-capable transport sshd');
  const port=await availablePort(),logs=join(ssh.directory,'et-logs'),log=join(ssh.directory,'etserver.log');
  await mkdir(logs,{mode:0o700});
  const daemon=new OwnedProcess(server,['--port',String(port),'--bindip','127.0.0.1','--logdir',logs,'--logtostdout'],ssh.directory,ssh.environment,false);
  daemon.child.stdout!.pipe(createWriteStream(log,{mode:0o600}));
  // ET binds its TCP port before its bootstrap router, which the server reports only once both exist.
  for(const deadline=performance.now()+10_000;;await delay(50)) {
    if(!await daemon.liveIdentity())throw new Error('Owned etserver stopped during startup');
    if(await listening(port) && /Creating server/.test(await readFile(log,'utf8').catch(()=>'')))break;
    if(performance.now()>deadline)throw new Error('Owned etserver was not ready');
  }
  return {port,sessions:async()=>etTerminalCount(await readFile(log,'utf8')),
    // The shells ET forks survive their server, so retire the whole tree this daemon owns.
    stop:async()=>{
      const root=await daemon.liveIdentity();
      const owned=root?await descendants(root):[];
      await daemon.stop();
      for(const child of owned)if(await sameIdentity(child))process.kill(child.pid,'SIGTERM');
      for(const child of owned)for(const deadline=performance.now()+2000;await identity(child.pid).then(current=>current?.start===child.start && !['Z','X'].includes(current.state));await delay(50))
        if(performance.now()>deadline)throw new Error('Owned ET shell survived teardown');
    }};
}
/** A UDP port nothing holds right now, so the range under test is one the server can really take. */
async function freeUdpPort() {
  const socket=createSocket('udp4');
  try {
    await new Promise<void>((done,fail)=>{socket.once('error',fail);socket.bind(0,'127.0.0.1',done);});
    return socket.address().port;
  } finally {await new Promise<void>(done=>socket.close(()=>done()));}
}

/** The `-p` ranges a custom server path was invoked with, one per bootstrap, from its wrapper's argument log. */
export const moshRanges=(log:string)=>log.split('\n').flatMap(line=>line.match(/(?:^| )-p ([0-9]+:[0-9]+)(?: |$)/)?.[1]??[]);

/** The UDP ports the fixture's own mosh-server holds, found through its sshd's process tree and the kernel socket table. */
export async function moshUdpPorts(ssh:Pick<SshFixture,'directory'|'daemon'>) {
  const root=await ssh.daemon.liveIdentity();
  if(!root)throw new Error('Owned Mosh namespace identity unavailable');
  const server=join(ssh.directory,'bin/mosh-server'),inodes=new Set<string>();
  for(const member of await descendants(root)) {
    if(await readlink(`/proc/${member.pid}/exe`).catch(()=> '')!==server)continue;
    for(const file of (await readdir(`/proc/${member.pid}/fd`).catch(()=>[])).slice(0,256)) {
      const inode=(await readlink(`/proc/${member.pid}/fd/${file}`).catch(()=> '')).match(/^socket:\[([0-9]+)\]$/)?.[1];
      if(inode)inodes.add(inode);
    }
  }
  const table=(await readFile('/proc/net/udp','utf8')).split('\n').slice(1).map(line=>line.trim().split(/\s+/));
  return table.filter(fields=>inodes.has(fields[9])).map(fields=>parseInt(fields[1].split(':')[1],16)).sort((a,b)=>a-b);
}

/**
 * The official mosh-server behind a custom path. The path is a wrapper that records its arguments and then
 * runs the fixture's real server, so a case can tell the configured path and range from the defaults.
 */
export async function startOwnedMosh() {
  const binary=await realpath(process.env.LAZYSH_NATIVE_MOSH_SERVER??(await sshCommand('locate owned Android Mosh server','sh',['-c','command -v mosh-server'])).trim());
  const ssh=await SshFixture.start(undefined,{privateTtyGroup:true,moshBinary:binary});
  try {
    const wrapper=join(ssh.directory,'custom-mosh-server'),log=join(ssh.directory,'mosh-wrapper-args');
    await writeFile(wrapper,`#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\nexec ${join(ssh.directory,'bin/mosh-server')} "$@"\n`,{mode:0o700});
    const udpPort=await freeUdpPort();
    return {ssh,wrapper,udpPort,facts:async()=>({ranges:moshRanges(await readFile(log,'utf8').catch(()=> '')),udpPorts:await moshUdpPorts(ssh)})};
  } catch(error) {await ssh.stop();throw error;}
}
/** What the owned host's `ai-usagebar` reports; the app reads it through the current companion. */
const quotaReport=(percent:number,fetchedAt:string,plan?:string)=>JSON.stringify({schema_version:1,primary:'openai',entries:[{id:'openai',display_name:'Owned quota',short_name:'own',plan,status:'ready',stale:false,fetched_at:fetchedAt,
  sections:[{type:'metric',label:'Weekly',value:`${percent} of 100`,percent,headline:'percent',reading:'used'}]}]});
const recordedLongAgo='2020-01-02T03:04:05Z';
/** One Claude response recorded long ago; Claude Code records no context window. */
const usageRecord=(usage:Record<string,number>)=>JSON.stringify({type:'assistant',uuid:'a1',sessionId:'owned-usage',timestamp:recordedLongAgo,
  message:{id:'m1',role:'assistant',content:[{type:'text',text:'owned'}],usage}})+'\n';
const usageCounters={input_tokens:120,output_tokens:12,cache_read_input_tokens:40};

/**
 * An exec sshd with the current companion, a stand-in `ai-usagebar` and one synthetic Claude transcript. `step` is the
 * instrumentation's closed set of host changes, plus `settings`, which reads back what the companion saved.
 */
export async function startOwnedUsage(agent:string,sdk:string) {
  const ssh=await SshFixture.start(undefined,{shellSeconds:300,agent:{binary:agent,sdk}});
  try {
    const report=join(ssh.directory,'quota.json'),transcript=join(ssh.directory,'.claude/projects/owned-usage/usage.jsonl');
    await writeFile(join(ssh.directory,'bin/ai-usagebar'),'#!/bin/sh\nexec /usr/bin/cat "$HOME/quota.json"\n',{mode:0o700,flag:'wx'});
    // No context probes and no notifications: the report file is the only account source.
    await mkdir(join(ssh.directory,'.config/lazysh'),{recursive:true,mode:0o700});
    await writeFile(join(ssh.directory,'.config/lazysh/account-usage.toml'),'[context]\nenabled=false\n[notifications]\nenabled=false\n',{mode:0o600});
    await mkdir(join(ssh.directory,'.claude/projects/owned-usage'),{recursive:true,mode:0o700});
    await writeFile(transcript,usageRecord({...usageCounters,cache_creation_input_tokens:8}),{mode:0o600});
    const first=new Date(),fetchedAt=first.toISOString();
    await writeFile(report,quotaReport(42,fetchedAt,'Owned plan'),{mode:0o600});
    const saved=async(name:string)=>JSON.parse(await readFile(join(ssh.directory,'.local/state/lazysh',name),'utf8'));
    const steps:Record<string,()=>Promise<Record<string,unknown>>>={
      refresh:async()=>{const at=new Date(first.getTime()+1000).toISOString();await writeFile(report,quotaReport(57,at,'Owned plan'));return {fetchedAt:at};},
      old:async()=>{await writeFile(report,quotaReport(58,recordedLongAgo));return {};},
      missing:async()=>{await writeFile(transcript,usageRecord(usageCounters));return {};},
      latest:async()=>{await writeFile(report,quotaReport(61,new Date().toISOString(),'Owned plan'));return {};},
      settings:async()=>({settings:await saved('settings.json'),features:await saved('host-features.json')}),
    };
    return {ssh,transcript,fetchedAt,step:async(name:unknown)=>{
      if(typeof name!=='string' || !Object.hasOwn(steps,name))throw new Error('step');
      return steps[name]();
    }};
  } catch(error) {await ssh.stop();throw error;}
}

export const etBinary=(name:'ET_SERVER_BIN'|'ET_TERMINAL_BIN')=>{
  const value=process.env[name];
  if(!value || !isAbsolute(value))throw new Error(`Set ${name} to the pinned official ET 7.0.0 binary`);
  return value;
};

/**
 * Owned emulator only. Starts a password-enabled primary sshd, a password bastion, a
 * second-key sshd for rotation and key-only sshds for the preview and device cases, then runs
 * the parity cases with the host control channel. The password sshds admit `LANG LC_*` like a stock Debian server.
 */
export async function androidSshParityAcceptance(root=resolve(import.meta.dir,'../..')) {
  const {serial,adb,device}=ownedEmulator('SSH parity acceptance');
  const agent=process.env.LAZYSH_TEST_AGENT_BIN,sdk=process.env.ANDROID_HOME;
  if(!agent || !sdk)throw new Error('The owned device case needs LAZYSH_TEST_AGENT_BIN and ANDROID_HOME');
  const password=randomBytes(16).toString('hex'),passphrase=randomBytes(12).toString('hex');
  const started:SshFixture[]=[];
  const reverses:number[]=[];
  let remote:string|undefined,keyboard:Awaited<ReturnType<typeof ownedSoftwareKeyboard>>|undefined,control:Server|undefined,listener:Awaited<ReturnType<typeof previewListener>>|undefined,et:Awaited<ReturnType<typeof startOwnedEt>>|undefined,share:ShareService|undefined;
  let primary=false;
  try {
    const etServer=etBinary('ET_SERVER_BIN'),etTerminal=etBinary('ET_TERMINAL_BIN');
    const fixtures={} as Fixtures;
    for(const name of servers)started.push(fixtures[name]=await SshFixture.start(undefined,{password,log:true,acceptEnv:true}));
    // Commands run (discovery needs `ss`), keys only and a longer shell: the preview case outlives the default 90 s.
    started.push(fixtures.preview=await SshFixture.start(undefined,{log:true,exec:true,shellSeconds:300}));
    // The password and log fixture cannot run commands; Auto and ET need exec requests, so they get their own sshd.
    const transport=await SshFixture.start(undefined,{companion:true});
    started.push(transport);
    et=await startOwnedEt(transport,etServer);
    // Mosh's UDP cannot ride `adb reverse`; the emulator reaches the host loopback as 10.0.2.2.
    const mosh=await startOwnedMosh();
    started.push(mosh.ssh);
    // The companion and SDK below answer `lazysh-agent devices ...` for the owned emulator, which this host's adb server lists.
    started.push(fixtures.devices=await SshFixture.start(undefined,{log:true,shellSeconds:300,agent:{binary:agent,sdk}}));
    const nonce=fixtures.primary.nonce;
    const proof=`PREVIEW_${nonce}`;
    listener=await previewListener(proof);
    // Keys only; SFTP serves Files and exec serves the repository's Git commands. A longer shell outlives the default 90 s.
    started.push(fixtures.files=await SshFixture.start(undefined,{log:true,sftp:true,shellSeconds:300}));
    const files=await writeFilesFixture(fixtures.files.directory,nonce);
    const usage=await startOwnedUsage(agent,sdk);
    started.push(usage.ssh);
    // The rotation case pins this device port to the primary key, then the host repoints it.
    const pinned={port:await availablePort()};
    const reverse=async(device_:number,host:number,rebind=false)=>{
      await device(['reverse',...(rebind?[]:['--no-rebind']),`tcp:${device_}`,`tcp:${host}`]);
      if(!reverses.includes(device_))reverses.push(device_);
    };
    // The real share service behind a throwaway-certificate TLS front; the debug app is told to trust that one root.
    share=await ShareService.start(root,1000);
    const channel=await listen(parityControl(fixtures,nonce,()=>reverse(pinned.port,fixtures.rotated.port,true),listener,et.sessions,mosh.facts,share,usage.step));
    control=channel.server;
    for(const port of [fixtures.primary.port,fixtures.bastion.port,fixtures.preview.port,fixtures.files.port,fixtures.devices.port,usage.ssh.port,channel.port,transport.port,et.port,share.port])await reverse(port,port);
    await reverse(pinned.port,fixtures.primary.port);
    keyboard=await ownedSoftwareKeyboard(adb,serial,5000,'aosp-latin');
    remote=`/data/local/tmp/lazysh-ui-ssh-${nonce}`;
    await device(['shell','mkdir','-m','700',remote]);
    const server=(fixture:SshFixture)=>({port:fixture.port,fingerprint:fixture.fingerprint,prompt:fixture.prompt});
    const userFingerprint=(await sshCommand('owned user fingerprint','ssh-keygen',['-l','-E','sha256','-f',join(fixtures.primary.directory,'user.pub')])).trim().split(/\s+/)[1];
    const data=join(fixtures.primary.directory,'android-parity-fixture.json');
    await writeFile(data,JSON.stringify({nonce,username:fixtures.primary.username,controlPort:channel.port,password,passphrase,
      privateKey:fixtures.primary.privateKey,publicKey:(await readFile(join(fixtures.primary.directory,'user.pub'),'utf8')).trim(),encryptedKey:await encryptedIdentity(fixtures.primary,passphrase),userFingerprint,
      challenge:fixtures.primary.challenge,expected:fixtures.primary.expected,
      primary:server(fixtures.primary),bastion:server(fixtures.bastion),preview:{...server(fixtures.preview),privateKey:fixtures.preview.privateKey,listener:listener.port,proof},files:{...server(fixtures.files),privateKey:fixtures.files.privateKey,...files},transport:{...server(transport),privateKey:transport.privateKey},share:{origin:share.origin,token:share.token,certificate:share.certificate},et:{port:et.port,terminal:etTerminal},
      mosh:{...server(mosh.ssh),privateKey:mosh.ssh.privateKey,host:'10.0.2.2',serverPath:mosh.wrapper,udpPort:mosh.udpPort},devices:{...server(fixtures.devices),privateKey:fixtures.devices.privateKey,serial},usage:{...server(usage.ssh),privateKey:usage.ssh.privateKey,transcript:usage.transcript,fetchedAt:usage.fetchedAt},rotation:{port:pinned.port,fingerprint:fixtures.rotated.fingerprint}}),{mode:0o600});
    if((await stat(data)).size>16*1024)throw new Error('Owned Android parity fixture exceeds native bound');
    await device(['push',data,`${remote}/fixture.json`]);
    await device(['shell','chmod','600',`${remote}/fixture.json`]);
    const android=join(root,'apps/client/src-tauri/gen/android');
    const report=join(android,'app/build/outputs/androidTest-results/ssh-parity-ui');
    await retainLaneReport(android,'ssh-parity-ui');
    const progress=new ParityProgress();
    const logcat=new OwnedProcess(adb,['-s',serial,'logcat','-v','brief','-T','1','TestRunner:I','*:S'],undefined,process.env,false);
    void logcat.done.catch(()=>{});
    logcat.child.stdout!.on('data',(chunk:Buffer)=>progress.push(String(chunk)));
    try {
    await new OwnedProcess(join(android,'gradlew'),['-p',android,':app:connectedUniversalDebugAndroidTest','--no-daemon',
      '-PabiList=x86_64','-ParchList=x86_64','-PtargetList=x86_64','-x',':app:rustBuildX86_64Debug','-PlazyshSshParityAcceptance=true',
      '-Pandroid.testInstrumentationRunnerArguments.class='+sshParityCases.map(name=>`${nativeClass}#${name}`).join(','),
      `-Pandroid.testInstrumentationRunnerArguments.lazyshSshFixture=${remote}/fixture.json`],root).finish('actual Android SSH parity instrumentation',900_000);
    } catch(error) {
      throw new Error(`${(error as Error).message}; ${progress.stalled()}`,{cause:error});
    } finally {
      console.log(`Owned Android SSH parity case durations:\n${progress.summary()}`);
      await logcat.stop().catch(()=>{});
    }
    const reports=(await readdir(report,{recursive:true})).filter(name=>name.endsWith('.xml')).map(name=>join(report,name));
    if(reports.length!==1)throw new Error('Expected one owned SSH parity native report');
    console.log(`Owned Android SSH parity: ${validateSshParityReport(await readFile(reports[0],'utf8'))} native cases passed against owned OpenSSH`);
  } catch(error){primary=true;throw error;}
  finally {
    await androidSshCleanup(primary,[
      ...ownedDeviceCleanup(device,{keyboard,reverses,remote}),
      ['control',()=>control?close(control):Promise.resolve()],
      ['preview-listener',()=>listener?close(listener.server):Promise.resolve()],
      ['ET',()=>et?.stop()??Promise.resolve()],
      ['share-service',()=>share?.stop()??Promise.resolve()],
      ...started.map(fixture=>['SSH',()=>fixture.stop()] as const),
    ]);
  }
}
