import {createHash,randomBytes,randomInt} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {chmod,lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {createServer,type Socket} from 'node:net';
import {networkInterfaces,userInfo} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {OwnedProcess,descendants,identity,type OwnedPid} from '../../../tests/support/ownedProcess';
import {assertDirectDriverEnvironment,assertIsolatedNetwork,guiEnvironment,hostRootArguments,inputMethodEnvironment,listenerInode,namespaceArguments} from './policy';
import {OwnedInputMethod} from './inputMethod';
import {acceptedConnectionOwner,describePeerEvidence,peerEvidence,socketInventory} from './socketOwner';
import {ClientTargetObserver} from './clientObserver';
import {executable,until} from './tools';
import {acceptedEndpointRoles,assertDistinctPorts,driverPorts,type OwnedPorts} from './ports';
import {applicationRetired,observeRelaunch,observeSessionOpen,staleSessionOutcome} from './relaunchObservation';

const ROOT=fileURLToPath(new URL('../../../',import.meta.url));
const BUS_NAME='app.lazysh.client.SingleInstance';
type Browser=Awaited<ReturnType<typeof import('webdriverio').remote>>;
type AppOwner={name:string;pid:number;start:string};

export function disposableVaultArguments(directory:string):string[] {
  if(!directory.startsWith('/tmp/lazysh-native-gui-')||resolve(directory)!==directory||/[\x00-\x1f\x7f]/.test(directory))throw new Error('Invalid disposable vault directory');
  return ['--foreground','--unlock','--components=secrets',`--control-directory=${join(directory,'runtime')}`];
}
export function secretServicePid(reply:string):number {
  const lines=reply.trim().split('\n'),match=lines[1]?.trim().match(/^uint32 ([1-9][0-9]*)$/);
  const pid=Number(match?.[1]);
  if(reply.length>2048||lines.length!==2||!lines[0].startsWith('method return ')||!Number.isSafeInteger(pid)||pid>2147483647)throw new Error('Invalid disposable Secret Service owner');
  return pid;
}
export function credentialItemPaths(reply:string):string[] {
  if(reply.length>4096)throw new Error('Disposable credential metadata exceeds its bound');
  const paths=[...reply.matchAll(/object path "([^"\n]+)"/g)].map(match=>match[1]);
  if(paths.length>8||paths.some(path=>!/^\/org\/freedesktop\/secrets\/collection\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*$/.test(path))||new Set(paths).size!==paths.length)throw new Error('Invalid disposable credential metadata');
  // Only the two object-path arrays from SearchItems, never secret retrieval.
  const body=reply.trim().split('\n').slice(1).join('\n');
  if(!reply.startsWith('method return ')||!/^\s*array \[\s*(?:object path "[^"\n]+"\s*)*\]\s*array \[\s*(?:object path "[^"\n]+"\s*)*\]\s*$/.test(body))throw new Error('Invalid disposable credential metadata');
  return paths;
}
/** The host's top-level entries, as `hostRootArguments` takes them. */
export async function hostRootEntries() {
  return Promise.all((await readdir('/',{withFileTypes:true})).map(async entry=>({name:entry.name,
    kind:entry.isSymbolicLink()?'symlink' as const:entry.isDirectory()?'directory' as const:'other' as const,
    target:entry.isSymbolicLink()?await readlink(`/${entry.name}`):undefined})));
}
export class NativeGui {
  browser?:Browser;
  private bus?:OwnedProcess;
  private display?:OwnedProcess;
  private secretService?:OwnedProcess;
  private secretImage='';
  private secretMembers:OwnedPid[]=[];
  private credentialItem?:string;
  private driver?:OwnedProcess;
  private readonly servers=new Map<string,OwnedProcess>();
  private clientObserver?:ClientTargetObserver;
  private xclipFile='';
  private readonly clipboardOwners:OwnedProcess[]=[];
  private ibus?:OwnedInputMethod;
  private env:NodeJS.ProcessEnv;
  private busAddress:string;
  private xSocket='';
  private driverFile='';
  private nativeDriverFile='';
  private resolverFile:string|undefined;
  private companionFile='';
  private root:string[]|undefined;
  private readonly hooks:OwnedProcess[]=[];
  private readonly home=userInfo().homedir;
  private members:OwnedPid[]=[];
  private readonly ports:OwnedPorts={target:0,driver:0,native:0};
  private readonly probes:Promise<void>[]=[];
  private readonly listener=createServer(socket=>{
    this.connections++;
    if(this.connections===1) {
      try {
        const role=acceptedEndpointRoles(socket,this.listener,this.ports);
        console.info(`Owned target accept: listener=${role.listener}; local=${role.local}; peer=${role.peer}; loopback=${role.loopback}; selfTuple=${role.selfTuple}`);
      } catch {console.info('Owned target accept endpoint unavailable');}
      this.probes.push(this.connectionOrigin(socket).catch(()=>{console.info('Owned native target origin unavailable');}).finally(()=>{socket.destroy();}));
    }
    else socket.destroy();
  });
  stage='fixture startup';
  connections=0;
  private constructor(readonly directory:string,readonly binary:string,private readonly testWorker:OwnedPid,private readonly disposableVault=false,private readonly inputMethod=false) {this.busAddress=`unix:path=${directory}/runtime/bus`;this.env=guiEnvironment(directory,this.busAddress);}

  static async start() {return this.startOwned(false);}
  static async startWithDisposableVault() {return this.startOwned(true);}
  static async startWithGotifyRoot(root:Buffer) {return this.startOwned(true,false,false,undefined,{file:'gotify-test-ca.pem',pem:root});}
  /** For a `sync-tls-acceptance` build, which trusts this one root for the owned loopback WebDAV server. */
  static async startWithSyncRoot(root:string) {return this.startOwned(true,false,false,undefined,{file:'sync-test-ca.pem',pem:root});}
  static async startWithReducedMotion() {return this.startOwned(false,true);}
  /** A real IBus daemon and Pinyin engine on the owned display; the application's GTK input-method module talks to it. */
  static async startWithInputMethod() {return this.startOwned(false,false,true);}
  /** `companion` becomes the managed copy in the private data directory, so this device's companion resolves before the application starts. */
  static async startWithCompanion(companion:Buffer) {return this.startOwned(false,false,false,companion);}
  static async startWithAcpFixture() {return this.startOwned(false,false,false,undefined,undefined,'debug');}
  private static async startOwned(disposableVault:boolean,reducedMotion=false,inputMethod=false,companion?:Buffer,testRoot?:{file:string;pem:Buffer|string},profile='release') {
    if(process.platform!=='linux'||!process.getuid||process.getuid()===0)throw new Error('Native GUI acceptance requires an unprivileged Linux account');
    assertDirectDriverEnvironment(process.env);
    // The published-companion lane downloads from GitHub on a disposable hosted runner, so it keeps the host network.
    if(process.env.LAZYSH_PUBLISHED_NATIVE_GUI!=='1')assertIsolatedNetwork(networkInterfaces());
    const binary=await executable(join(ROOT,'target',profile,'lazysh'),'fresh bundled application','lazysh');
    const testWorker=await identity(process.pid);if(!testWorker)throw new Error('Native GUI test worker identity unavailable');
    const directory=await mkdtemp('/tmp/lazysh-native-gui-');
    const fixture=new NativeGui(directory,binary,testWorker,disposableVault,inputMethod);
    try {await fixture.setup(reducedMotion,companion,testRoot);return fixture;}
    catch(error) {try{await fixture.stop();}catch(cleanup){throw new AggregateError([error,cleanup],'Native GUI startup and cleanup failed');}throw error;}
  }
  private async command(stage:string,program:string,args:string[]) {
    return new OwnedProcess(program,args,this.directory,this.env).finish(stage,5000);
  }
  private async setup(reducedMotion:boolean,companion?:Buffer,testRoot?:{file:string;pem:Buffer|string}) {
    await chmod(this.directory,0o700);
    for(const name of ['home','config','data','cache','runtime','services'])await mkdir(join(this.directory,name),{mode:0o700});
    if(companion) {
      this.companionFile=join(this.directory,'data/lazysh/companion/lazysh-agent');
      await mkdir(dirname(this.companionFile),{recursive:true,mode:0o700});
      await writeFile(this.companionFile,companion,{flag:'wx',mode:0o700});
      // The companion rejects a state path with an ancestor owned by another account, so the namespace gets its own `/`; see hostRootArguments.
      this.root=hostRootArguments(await hostRootEntries());
    }
    if(reducedMotion) {
      const gtk=join(this.directory,'config','gtk-3.0');await mkdir(gtk,{mode:0o700});
      // GTK3 reads this private OS setting before the driver/app initializes GTK.
      await writeFile(join(gtk,'settings.ini'),'[Settings]\ngtk-enable-animations=false\n',{mode:0o600,flag:'wx'});
    }
    const tools=await Promise.all([
      executable(process.env.LAZYSH_NATIVE_GUI_DRIVER??'','tauri-driver2.1.0','tauri-driver'),
      executable(process.env.LAZYSH_NATIVE_GUI_WEBKIT_DRIVER??'/usr/bin/WebKitWebDriver','matching WebKitWebDriver','WebKitWebDriver'),
      executable(process.env.LAZYSH_NATIVE_GUI_XVFB??'/usr/bin/Xvfb','Xvfb','Xvfb'),
    ]);
    [this.driverFile,this.nativeDriverFile]=tools;
    // tauri-driver2.1.0 has no --version option; verify its pinned Cargo install receipt.
    const receipt=join(dirname(dirname(this.driverFile)),'.crates2.json');
    if((await stat(receipt)).size>64*1024)throw new Error('Native GUI driver install receipt exceeds its bound');
    const installed=JSON.parse(await readFile(receipt,'utf8')).installs?.['tauri-driver 2.1.0 (registry+https://github.com/rust-lang/crates.io-index)'];
    if(installed?.version_req!=='=2.1.0'||!Array.isArray(installed.bins)||!installed.bins.includes('tauri-driver'))throw new Error('Native GUI requires the pinned Cargo tauri-driver2.1.0 installation');
    const busConfig=join(this.directory,'bus.conf');
    await writeFile(busConfig,`<busconfig><type>session</type><listen>unix:path=${this.directory}/runtime/bus</listen><auth>EXTERNAL</auth><servicedir>${this.directory}/services</servicedir><policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>`,{mode:0o600});
    this.bus=new OwnedProcess('/usr/bin/dbus-daemon',['--nofork','--print-address=1',`--config-file=${busConfig}`],this.directory,this.env);
    this.busAddress=await until('private bus',async()=>{
      if(!await this.bus!.liveIdentity())throw new Error('Owned GUI bus stopped during startup');
      const value=this.bus!.stdout.trim();return /^unix:path=\/[A-Za-z0-9_./-]+(?:,guid=[0-9a-f]+)?$/.test(value)?value:undefined;
    });
    // Keep only the owned path, not DBus's optional connection GUID, in child configuration.
    this.busAddress=this.busAddress.split(',')[0];
    const number=randomInt(1000,10000);
    this.xSocket=`/tmp/.X11-unix/X${number}`;
    for(const path of [this.xSocket,`/tmp/.X${number}-lock`]) {
      if(await lstat(path).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))throw new Error('Owned GUI display slot was already occupied');
    }
    await writeFile(join(this.directory,'authority'),'',{mode:0o600});
    this.env=guiEnvironment(this.directory,this.busAddress,number);
    await this.command('private X authorization','/usr/bin/xauth',['-f',this.env.XAUTHORITY!,'add',`:${number}`,'.',randomBytes(16).toString('hex')]);
    this.display=new OwnedProcess(tools[2],[`:${number}`,'-screen','0','1280x900x24','-nolisten','tcp','-auth',this.env.XAUTHORITY!],this.directory,this.env);
    await until('owned X display',async()=>{
      const owner=await this.display!.liveIdentity();if(!owner)throw new Error('Owned X display stopped during startup');
      const pid=await readFile(`/tmp/.X${number}-lock`,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
      if(Number(pid.trim())!==owner.pid)return;
      const socket=await lstat(this.xSocket).catch(error=>{if(error.code==='ENOENT')return;throw error;});
      return socket?.isSocket()&&socket.uid===process.getuid!()?true:undefined;
    });
    await new Promise<void>((yes,no)=>{this.listener.once('error',no);this.listener.listen(0,'127.0.0.1',yes);});
    const port=(this.listener.address() as {port:number}).port;
    this.ports.target=port;
    this.clientObserver=new ClientTargetObserver(port,()=>{console.info(`Owned test runner target connection during ${this.stage}`);});
    const config=join(this.directory,'config','app.lazysh.client');await mkdir(config,{mode:0o700});
    if(testRoot)await writeFile(join(config,testRoot.file),testRoot.pem,{mode:0o600,flag:'wx'});
    await writeFile(join(config,'hosts.json'),JSON.stringify([
      {id:'gui-first',name:'Primary GUI host',hostname:'127.0.0.1',port,username:'owned'},
      {id:'gui-selected',name:'Selected GUI host',hostname:'127.0.0.1',port,username:'owned'},
    ]),{mode:0o600});
    if(process.env.LAZYSH_PUBLISHED_NATIVE_GUI==='1') {
      let kind:'REGULAR'|'RUN_SYMLINK'|'OTHER'|'UNAVAILABLE'='UNAVAILABLE';
      try {
        const link=await lstat('/etc/resolv.conf'),file=await realpath('/etc/resolv.conf'),metadata=await lstat(file);
        if(metadata.isFile() && metadata.size>0 && metadata.size<=65_536) {
          kind=link.isFile()?'REGULAR':link.isSymbolicLink() && file.startsWith('/run/')?'RUN_SYMLINK':'OTHER';
          this.resolverFile=file;
        }
      }catch { /* Emit only the finite classification, never resolver contents or filesystem errors. */ }
      console.info(`Published native resolver kind=${kind}`);
      if(!this.resolverFile)throw new Error('Published native GUI resolver file is unavailable');
    }
    const [driverPort,nativePort]=await driverPorts();
    this.ports.driver=driverPort;this.ports.native=nativePort;assertDistinctPorts(this.ports);
    if(this.disposableVault)await this.startDisposableVault();
    if(this.inputMethod) {
      this.env=inputMethodEnvironment(this.env,`unix:path=${this.directory}/runtime/ibus`);
      this.ibus=await OwnedInputMethod.start(this.directory,this.env);
    }
    this.driver=this.namespaced(this.driverFile,['--port',String(driverPort),'--native-port',String(nativePort),'--native-host','127.0.0.1','--native-driver',this.nativeDriverFile]);
    await until('owned driver listeners',async()=>await this.ownsListener(driverPort,this.driverFile)&&await this.ownsListener(nativePort,this.nativeDriverFile)?true:undefined);
    await this.openBrowser();
    const digest=createHash('sha256');for await(const chunk of createReadStream(this.binary))digest.update(chunk);
    console.info(`Owned native GUI binary sha256=${digest.digest('hex')}`);
  }
  private async openBrowser() {
    await this.assertDisplay();
    const {remote}=await import('webdriverio');
    const capabilities:WebdriverIO.Capabilities&{'tauri:options':{application:string}}={
      'tauri:options':{application:this.binary},'wdio:enforceWebDriverClassic':true,
    };
    this.browser=await observeSessionOpen(()=>remote({hostname:'127.0.0.1',port:this.ports.driver,path:'/',logLevel:'silent',connectionRetryCount:0,connectionRetryTimeout:20_000,
      capabilities}),async()=>{
      const images=await Promise.all((await this.processes()).map(async member=>{
        const image=await readlink(`/proc/${member.pid}/exe`).catch(()=>undefined);
        return (await identity(member.pid))?.start===member.start?image:undefined;
      }));
      const owner=await this.busCall('NameHasOwner',BUS_NAME).catch(()=>'');
      const singleton=owner.match(/\bboolean (true|false)\s*$/)?.[1];
      return {tauriDriver:images.includes(this.driverFile),webKitDriver:images.includes(this.nativeDriverFile),application:images.includes(this.binary),
        singleton:singleton==='true'?'present':singleton==='false'?'absent':'unavailable'};
    },async()=>{
      // Not processes(): polling a starting application must not fill its bounded process history.
      const root=await this.driver?.liveIdentity();
      const images=await Promise.all((root?await descendants(root):[]).map(member=>readlink(`/proc/${member.pid}/exe`).catch(()=>undefined)));
      return images.includes(this.binary);
    });
    const url=new URL(await this.browser.getUrl());
    if(!((url.protocol==='tauri:'&&url.hostname==='localhost')||(url.protocol==='http:'&&url.hostname==='tauri.localhost')))throw new Error('Native GUI did not load its bundled frontend');
    return this.appOwner();
  }
  /** SIGKILL only the owned application, then start it again on the same private profile. */
  async killAndRelaunch():Promise<AppOwner> {
    const killed=await this.appOwner();
    process.kill(killed.pid,'SIGKILL');
    const nameOwned=async()=>!(await this.busCall('NameHasOwner',BUS_NAME)).trimEnd().endsWith('boolean false');
    await observeRelaunch('retirement',()=>until('killed application retirement and single-instance name release',
      async()=>applicationRetired(killed,await identity(killed.pid),nameOwned),5000));
    const stale=this.browser;this.browser=undefined;
    // The driver session lost its application; ending it must not wait on that process.
    const deletion=await observeRelaunch('stale-session',()=>staleSessionOutcome(stale));
    try { console.info(`Owned GUI relaunch: phase=stale-session; outcome=${deletion}`); } catch { /* Preserve the relaunch result. */ }
    const relaunched=await observeRelaunch('new-session-and-owner',()=>this.openBrowser());
    if(relaunched.pid===killed.pid&&relaunched.start===killed.start)throw new Error('Owned application was not relaunched');
    return relaunched;
  }
  /** Whether WebKit has written text to the private profile on disk, not only to page memory. */
  async profileContains(text:string) {
    const encodings=[Buffer.from(text,'utf8'),Buffer.from(text,'utf16le')];
    const pending=[join(this.directory,'data')];let files=0;
    while(pending.length) {
      const directory=pending.pop()!;
      for(const entry of await readdir(directory,{withFileTypes:true})) {
        const path=join(directory,entry.name);
        if(entry.isDirectory()){pending.push(path);continue;}
        if(!entry.isFile())continue;
        if(++files>4096)throw new Error('Owned GUI profile exceeds its file bound');
        if((await stat(path)).size>16*1024*1024)continue;
        const bytes=await readFile(path);
        if(encodings.some(encoded=>bytes.includes(encoded)))return true;
      }
    }
    return false;
  }
  private namespaced(program:string,args:string[],captureOutput=true,env=this.env) {
    return new OwnedProcess('/usr/bin/bwrap',namespaceArguments(program,args,this.directory,this.home,this.xSocket,[this.binary,this.driverFile,this.nativeDriverFile,...(this.resolverFile?[this.resolverFile]:[]),...(this.secretImage?[this.secretImage]:[])],this.root),this.directory,env,captureOutput);
  }
  private async connectionOrigin(socket:Socket) {
    const stage=this.stage,ports={client:socket.remotePort,target:socket.localPort};
    const members=async()=>[this.testWorker,...(this.driver?await this.processes():[])];
    const owner=await acceptedConnectionOwner(socket,members);
    const image=owner?.executable;
    const origin=!owner?'unattributed':owner.identity.pid===this.testWorker.pid?'owned test runner':image===this.binary?'owned application':image===this.driverFile?'owned tauri-driver':image===this.nativeDriverFile?'owned WebKit driver':'owned browser child';
    console.info(`Owned native target connection during ${stage}; origin=${origin}`);
    if(!owner)console.info(`Owned native target unattributed peer evidence: ${describePeerEvidence(await peerEvidence(ports,members))}`);
  }
  private async assertDisplay() {
    const owner=await this.display?.liveIdentity();
    const number=this.env.DISPLAY?.slice(1);
    if(!owner||!number||Number((await readFile(`/tmp/.X${number}-lock`,'utf8')).trim())!==owner.pid)throw new Error('Owned GUI display identity changed');
  }
  private async processes() {
    const root=await this.driver?.liveIdentity();if(!root)throw new Error('Owned GUI namespace supervisor stopped');
    const items=await descendants(root);
    const retained=new Map(this.members.map(item=>[`${item.pid}:${item.start}`,item]));
    for(const item of items)retained.set(`${item.pid}:${item.start}`,item);
    if(retained.size>128)throw new Error('Owned GUI process history bound exceeded');
    this.members=[...retained.values()];
    return items;
  }
  private async ownsListener(port:number,program:string) {
    const members=await this.processes();
    const inode=listenerInode(await socketInventory(),port);if(!inode)return false;
    const hostNamespace=await readlink('/proc/self/ns/pid');
    for(const item of members) {
      try {
        if(await readlink(`/proc/${item.pid}/exe`)!==program||await readlink(`/proc/${item.pid}/ns/pid`)===hostNamespace||(await stat(`/proc/${item.pid}`)).uid!==process.getuid!())continue;
        for(const fd of (await readdir(`/proc/${item.pid}/fd`)).slice(0,256))if(await readlink(`/proc/${item.pid}/fd/${fd}`).catch(()=>undefined)===`socket:[${inode}]`) {
          return (await identity(item.pid))?.start===item.start;
        }
      } catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }
    return false;
  }
  private busCall(method:'GetNameOwner'|'GetConnectionUnixProcessID'|'NameHasOwner',value:string) {
    return this.command('owned private bus observation','/usr/bin/dbus-send',[
      `--bus=${this.busAddress}`,'--print-reply','--reply-timeout=1000','--dest=org.freedesktop.DBus','/org/freedesktop/DBus',`org.freedesktop.DBus.${method}`,`string:${value}`]);
  }
  private async busName(service:string) {
    const name=(await this.busCall('GetNameOwner',service)).match(/\bstring "(:[0-9]+\.[0-9]+)"/)?.[1];
    if(!name)throw new Error('Owned private bus name unavailable');return name;
  }
  private async startDisposableVault() {
    this.secretImage=await executable(process.env.LAZYSH_NATIVE_GUI_SECRET_SERVICE??'','disposable Secret Service','gnome-keyring-daemon');
    if((await readdir(this.env.XDG_DATA_HOME!)).length)throw new Error('Disposable vault data directory was not empty');
    this.secretService=this.namespaced(this.secretImage,disposableVaultArguments(this.directory),false);
    this.secretService.child.stdin!.end('lazysh-owned-disposable-keyring-only');
    await until('disposable Secret Service',async()=>{
      if(!await this.secretService!.liveIdentity())throw new Error('Disposable Secret Service stopped during startup');
      return /\bboolean true\s*$/.test(await this.busCall('NameHasOwner','org.freedesktop.secrets'))?true:undefined;
    },5000);
    await this.assertSecretServiceOwner();
  }
  private async assertSecretServiceOwner() {
    const root=await this.secretService?.liveIdentity();if(!root)throw new Error('Disposable Secret Service scope unavailable');
    const before=await descendants(root),name=await this.busName('org.freedesktop.secrets');
    // The broker uses its own/test worker's PID namespace, not an assumed global host PID.
    const pid=secretServicePid(await this.busCall('GetConnectionUnixProcessID',name));
    const selected=before.find(item=>item.pid===pid);
    const same=(a:OwnedPid|undefined,b:OwnedPid|undefined)=>!!a&&!!b&&a.pid===b.pid&&a.start===b.start&&a.parent===b.parent&&!['Z','X'].includes(b.state);
    if(!selected||(await stat(`/proc/${pid}`)).uid!==process.getuid!()||await readlink(`/proc/${pid}/exe`)!==this.secretImage||!same(selected,await identity(pid))
      ||await readlink(`/proc/${pid}/ns/pid`)===await readlink('/proc/self/ns/pid'))throw new Error('Disposable Secret Service owner is not the owned daemon');
    if(await this.busName('org.freedesktop.secrets')!==name||!same(root,await this.secretService?.liveIdentity()))throw new Error('Disposable Secret Service ownership changed');
    const after=await descendants(root);
    if(!same(selected,after.find(item=>item.pid===pid))||!same(selected,await identity(pid))||await readlink(`/proc/${pid}/exe`)!==this.secretImage)throw new Error('Disposable Secret Service ancestry changed');
    const retained=new Map(this.secretMembers.map(item=>[`${item.pid}:${item.start}`,item]));
    for(const item of after)retained.set(`${item.pid}:${item.start}`,item);
    this.secretMembers=[...retained.values()];
  }
  /** The app's items in the disposable Secret Service: saved host credentials, and the sync enrollment once configured. */
  async disposableCredentialItems() {
    await this.assertSecretServiceOwner();
    const reply=await this.command('owned credential item metadata','/usr/bin/dbus-send',[
      `--bus=${this.busAddress}`,'--print-reply','--reply-timeout=1000','--dest=org.freedesktop.secrets','/org/freedesktop/secrets',
      'org.freedesktop.Secret.Service.SearchItems','dict:string:string:service,app.lazysh.client.credentials']);
    const items=credentialItemPaths(reply);
    await this.assertSecretServiceOwner();
    return items;
  }
  async assertDisposableCredential(expected:'empty'|'saved'|'unchanged') {
    const items=await this.disposableCredentialItems();
    if(expected==='empty') {if(items.length)throw new Error('Disposable credential was not absent');}
    else {
      if(items.length!==1)throw new Error('Disposable credential item was not unique');
      if(expected==='saved') {if(this.credentialItem!==undefined)throw new Error('Disposable credential baseline was already captured');this.credentialItem=items[0];}
      else if(items[0]!==this.credentialItem)throw new Error('Disposable credential item identity changed');
    }
  }
  private async stopDisposableVault() {
    if(!this.secretService)return;
    await this.secretService.stop();
    await until('disposable Secret Service retirement',async()=>{
      const live=await Promise.all(this.secretMembers.map(async item=>(await identity(item.pid))?.start===item.start));
      return live.some(Boolean)?undefined:true;
    },2000);
    if(!/\bboolean false\s*$/.test(await this.busCall('NameHasOwner','org.freedesktop.secrets')))throw new Error('Disposable Secret Service name survived cleanup');
  }
  get inputMethodSession() {
    if(!this.ibus)throw new Error('Owned input method was not started');
    return this.ibus;
  }
  async appOwner():Promise<AppOwner> {
    await this.assertDisplay();
    const name=await this.busName(BUS_NAME);
    const pid=Number((await this.busCall('GetConnectionUnixProcessID',name)).match(/\buint32 ([0-9]+)/)?.[1]);
    const owned=(await this.processes()).find(item=>item.pid===pid);
    if(!owned||await readlink(`/proc/${pid}/exe`)!==this.binary||(await identity(pid))?.start!==owned.start)throw new Error('Singleton owner is not the owned GUI binary');
    return {name,pid,start:owned.start};
  }
  private async xclip(args:string[],target='UTF8_STRING') {
    this.xclipFile||=await executable(process.env.LAZYSH_NATIVE_GUI_XCLIP??'/usr/bin/xclip','xclip','xclip');
    await this.assertDisplay();
    return new OwnedProcess(this.xclipFile,['-selection','clipboard','-target',target,...args],this.directory,this.env);
  }
  /** The text another X client reads from CLIPBOARD, or undefined while no client owns it. */
  async readClipboard(target='UTF8_STRING'):Promise<string|undefined> {
    return (await this.xclip(['-out'],target)).finish('owned X clipboard read',5000).catch(error=>{
      if(/exit=1$/.test((error as Error).message))return undefined;throw error;
    });
  }
  /** Makes a separate X client own CLIPBOARD with `text`; it serves the selection until replaced or the fixture stops. */
  async seedClipboard(text:string,target='UTF8_STRING') {
    const owner=await this.xclip(['-quiet','-in'],target);
    this.clipboardOwners.push(owner);
    owner.child.stdin!.end(text);
    await until('owned X clipboard seed',async()=>await this.readClipboard(target)===text?true:undefined,5000);
  }
  /** Makes a separate X client own CLIPBOARD with a PNG, as a screenshot tool does. */
  async seedClipboardImage(png:Buffer) {
    const owner=await this.xclip(['-quiet','-in'],'image/png');
    this.clipboardOwners.push(owner);
    owner.child.stdin!.end(png);
    await until('owned X clipboard image seed',async()=>(await this.readClipboard('TARGETS'))?.includes('image/png')||undefined,5000);
  }
  /** Puts a recording `xdg-open` first on the application's PATH; returns the URLs it was asked to open so far. */
  async stubUrlOpener() {
    const directory=join(this.directory,'bin'),log=join(directory,'opened');
    await mkdir(directory,{mode:0o700});
    await writeFile(join(directory,'xdg-open'),`#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`,{mode:0o700,flag:'wx'});
    return async()=>(await readFile(log,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;})).split('\n').filter(Boolean);
  }
  async secondary(args:string[],cwd=this.directory) {
    const canonical=await realpath(cwd);
    if(canonical!==this.directory && !canonical.startsWith(this.directory+'/'))throw new Error('Secondary cwd must stay within the owned fixture');
    await this.handoff('actual secondary CLI handoff','/usr/bin/env',['--chdir',canonical,this.binary,...args]);
  }
  /** Opens `url` with the real `xdg-open`, the owned binary being the private profile's registered handler of `lazysh://` links. */
  async openUrl(url:string) {
    if(!/^lazysh:\/\/[A-Za-z0-9_=?&.:/-]+$/.test(url)||!/^[A-Za-z0-9_./-]+$/.test(this.binary))throw new Error('Invalid owned URL dispatch');
    const applications=join(this.directory,'data','applications');
    await mkdir(applications,{recursive:true,mode:0o700});
    await writeFile(join(applications,'lazysh-gui-fixture.desktop'),`[Desktop Entry]\nType=Application\nName=lazysh GUI fixture\nExec=${this.binary} %u\nMimeType=x-scheme-handler/lazysh;\nNoDisplay=true\n`,{mode:0o600});
    await writeFile(join(this.directory,'config','mimeapps.list'),'[Default Applications]\nx-scheme-handler/lazysh=lazysh-gui-fixture.desktop\n',{mode:0o600});
    await this.handoff('actual OS URL dispatch','/usr/bin/xdg-open',[url]);
  }
  private async handoff(stage:string,program:string,args:string[]) {
    const original=await this.appOwner();
    await this.namespaced(program,args).finish(stage,10_000);
    const current=await this.appOwner();
    if(JSON.stringify(current)!==JSON.stringify(original))throw new Error('Secondary CLI replaced the original GUI owner');
    if((await this.browser!.getWindowHandles()).length!==1)throw new Error('Secondary CLI created another native window');
  }
  /** Runs the managed companion the way an agent's hook does, with the event on stdin, in the application's own environment and namespace, so it reports to the state this device's companion reads. */
  hook(args:string[],event:Record<string,unknown>) {
    if(!this.companionFile)throw new Error('Native GUI was not started with a companion');
    // Storage diagnostics name the phase and error class of a refused state, never its content.
    const hook=this.namespaced(this.companionFile,args,true,{...this.env,TMUX_PANE:'%7',LAZYSH_STORAGE_DIAGNOSTICS:'1'});
    hook.child.stdin!.end(JSON.stringify(event));
    this.hooks.push(hook);
    return hook;
  }
  /** Waits for a hook; a failure carries the companion's own stderr, which the exit code alone does not. */
  async finishHook(hook:OwnedProcess,stage:string,milliseconds:number) {
    try {return await hook.finish(stage,milliseconds);}
    catch(error) {throw new Error(`${(error as Error).message}\nstderr: ${hook.stderr.trim()}`,{cause:error});}
  }
  /** Start an owned Python helper that prints `{"event":"ready"}` once it is serving. */
  private async helper(script:string,args:string[]) {
    if(this.servers.has(script))throw new Error(`Owned ${script} already started`);
    const interpreter=await realpath(process.env.LAZYSH_NATIVE_GUI_PYTHON??'/usr/bin/python3'),name=basename(interpreter);
    if(!/^python3(?:\.[0-9]+)?$/.test(name))throw new Error('Owned native GUI helpers require the system Python 3');
    const server=new OwnedProcess(await executable(interpreter,'owned helper interpreter',name),
      ['-I','-B',join(dirname(fileURLToPath(import.meta.url)),script),...args],this.directory,this.env);
    this.servers.set(script,server);
    await until(script,async()=>{
      if(!await server.liveIdentity())throw new Error(`Owned ${script} stopped during startup`);
      return server.stdout.startsWith('{"event":"ready"}\n')?true:undefined;
    },10_000);
    return server;
  }
  /** An owned Desktop Notifications server on this private bus; see ownedNotifications.py. */
  notificationServer() {return this.helper('ownedNotifications.py',[this.busAddress]);}
  /** An owned xdg-desktop-portal Inhibit server on this private bus; see ownedPortal.py. */
  async portalServer() {
    // The bus answers StartServiceByName only for a name with an activation file. While the server owns the name
    // nothing is launched; once it is gone the bus runs `false`, so activation fails as it does without a portal.
    await writeFile(join(this.directory,'services','org.freedesktop.portal.Desktop.service'),'[D-BUS Service]\nName=org.freedesktop.portal.Desktop\nExec=/usr/bin/false\n',{mode:0o600,flag:'wx'});
    return this.helper('ownedPortal.py',[this.busAddress]);
  }
  /** Move the pointer off and back onto the application window, which on this display gives up and regains its focus; see ownedPointer.py. */
  async pointer() {
    const helper=await this.helper('ownedPointer.py',[]);
    const move=async(command:'leave'|'enter')=>{
      const lines=()=>helper.stdout.split('\n').filter(Boolean).length,seen=lines();
      helper.child.stdin!.write(`${command}\n`);
      await until(`owned pointer ${command}`,async()=>lines()>seen?true:undefined,5000);
    };
    return {leave:()=>move('leave'),enter:()=>move('enter')};
  }
  async screenshot() {
    await this.appOwner();
    const directory=resolve(ROOT,'apps/client/test-results/native-gui');await mkdir(directory,{recursive:true});
    await this.browser?.saveScreenshot(join(directory,'owned-synthetic-window.png'));
  }
  async stop() {
    const failures:unknown[]=[];
    for(const cleanup of [
      async()=>{await Promise.all(this.probes);},
      async()=>{await Promise.all(this.hooks.map(hook=>hook.stop()));},
      async()=>{if(this.browser)await this.browser.deleteSession();},
      async()=>{if(this.driver){if(await this.driver.liveIdentity())await this.processes();await this.driver.stop();}},
      async()=>{await until('owned namespace retirement',async()=>{
        const live=await Promise.all(this.members.map(async item=>(await identity(item.pid))?.start===item.start));
        return live.some(Boolean)?undefined:true;
      },2000);},
      async()=>{await this.stopDisposableVault();},
      async()=>{for(const server of this.servers.values())await server.stop();},
      async()=>{await this.ibus?.stop();},
      async()=>{for(const owner of this.clipboardOwners)await owner.stop();},
      async()=>{if(this.display)await this.display.stop();},
      async()=>{if(this.bus)await this.bus.stop();},
      async()=>{if(this.clientObserver){this.clientObserver.stop();console.info(`Owned test-worker observer: ${this.clientObserver.status()}; target connections=${this.clientObserver.targetConnections}`);}},
      async()=>{if(this.listener.listening)await new Promise<void>((yes,no)=>this.listener.close(error=>error?no(error):yes()));},
      async()=>{await rm(this.directory,{recursive:true,force:true});},
    ])try{await cleanup();}catch(error){failures.push(error);}
    if(failures.length)throw new AggregateError(failures,'Owned native GUI cleanup failed');
  }
}
