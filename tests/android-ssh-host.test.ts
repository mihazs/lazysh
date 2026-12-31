import {expect,test} from 'bun:test';
import {chmod,link,lstat,mkdir,mkdtemp,readFile,realpath,rm,stat,symlink,truncate,unlink,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {userInfo} from 'node:os';
import {SshFixture,listening,androidSshAcceptance,androidSshCleanup,OwnedProcess,checkRawReceiverIdentity,recordedCompanionBytes,prepareRecordedConversation,IME_TRANSACTION_WIRE,IME_CHAT_WIRE} from './support/androidSsh';
import {HerdrFixture,agentsFixture,herdrFocusIn,herdrGestureFocusVerified,herdrPanelRows,herdrTools} from './support/androidHerdr';
import {agentBoardDecisions,agentBoardMultiplexers,prepareAgentBoardHooks,zellijSession} from './support/androidAgentBoard';
import {TmuxFixture} from './support/androidTmux';
import {ZellijFixture} from './support/androidZellij';
import {androidForceStopRestoreAcceptance} from './support/androidForceStopRestore';
import {installedCompanion,type PublishedCompanion} from '../apps/client/published-native-e2e/release';
import {observeAndroidMoshBackground} from './support/androidMoshBackground';
import {observeAndroidUploadRecovery,UPLOAD_RECOVERY_QUIET_MS} from './support/androidUploadRecovery';
import {OwnedSshRelay} from '../apps/client/native-e2e/sshRelay';
import {sshCommand,receiverProbeErrors,moshStartupFailure} from './support/sshFixture';
import {identity,reportOwnedTeardownFailure} from './support/ownedProcess';

test('the owned Mosh failure receipt distinguishes capability refusal from display binding',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-mosh-receipt-');
  try {
    const path=join(directory,'mosh-bootstraps');
    const capability='This guarded Herdr client cannot supply a private Mosh startup receipt.';
    const binding='Mosh entry could not establish its selected display binding.';
    expect(await moshStartupFailure(capability,directory)).toEqual({stage:'startup-capability',bootstrapAttempts:'unavailable'});
    await writeFile(path,'');
    expect(await moshStartupFailure(capability,directory)).toEqual({stage:'startup-capability',bootstrapAttempts:0});
    await writeFile(path,'bootstrap\n');
    expect(await moshStartupFailure(binding,directory)).toEqual({stage:'display-binding',bootstrapAttempts:1});
    await writeFile(path,'bootstrap\nbootstrap\n');
    expect(await moshStartupFailure(binding,directory)).toEqual({stage:'display-binding',bootstrapAttempts:2});
    await writeFile(path,'private-text'.repeat(12));
    expect(await moshStartupFailure(binding,directory)).toEqual({stage:'display-binding',bootstrapAttempts:'unavailable'});
    await unlink(path);
    await symlink('/dev/null',path);
    expect(await moshStartupFailure(binding,directory)).toEqual({stage:'display-binding',bootstrapAttempts:'unavailable'});
    expect(await moshStartupFailure('other error',directory)).toBeUndefined();
  } finally {await rm(directory,{recursive:true});}
});

test.skipIf(process.platform!=='linux')('actual owned OpenSSH authenticates only its ephemeral key and emits non-echoable shell proof',async()=>{
  const fixture=await SshFixture.start();
  const port=fixture.port;
  try {
    expect((await stat(fixture.directory)).mode&0o777).toBe(0o700);
    expect(await readFile(join(fixture.directory,'sshd_config'),'utf8')).toContain('timeout --kill-after=1s 90s');
    expect((await stat(join(fixture.directory,'user'))).mode&0o777).toBe(0o600);
    const client=await fixture.client();
    expect(fixture.challenge).not.toContain(fixture.expected);
    client.child.stdin!.end(`${fixture.challenge}\nexit\n`);
    const output=await client.finish('actual SSH shell',5000);
    expect(output).toContain(fixture.prompt);
    expect(output).toContain(fixture.expected);
    const trustOption=client.child.spawnargs.find(value=>value.startsWith('UserKnownHostsFile='));
    expect(trustOption).toBeDefined();
    const trust=trustOption!.slice('UserKnownHostsFile='.length);
    expect(trust.startsWith(`${fixture.directory}/`)).toBe(true);
    expect((await stat(trust)).mode&0o777).toBe(0o600);
    const pin=await readFile(trust);
    await chmod(trust,0o400);
    const rejected=await fixture.client(false);
    expect(await readFile(trust)).toEqual(pin);
    expect((await stat(trust)).mode&0o777).toBe(0o400);
    await expect(rejected.finish('no ephemeral credential',5000)).rejects.toThrow('Owned fixture failed: no ephemeral credential');
  } finally {await fixture.stop();}
  expect(await listening(port)).toBe(false);
},15_000);

async function verifyCompanionFixture(privateTtyGroup:boolean) {
  const fixture=await SshFixture.start(undefined,{companion:true,privateTtyGroup});
  try {
    expect(await readFile(join(fixture.directory,'sshd_config'),'utf8')).toContain('timeout --kill-after=1s 600s');
    const command=await fixture.client(true,'printf "%s\\n" "$HOME" "$XDG_DATA_HOME" "$LAZYSH_STATE_DIR"; if command -v lazysh-agent >/dev/null 2>&1; then exit 1; fi');
    expect((await command.finish('owned companion exec environment',5000)).trim().split('\n')).toEqual([fixture.directory,join(fixture.directory,'data'),join(fixture.directory,'state')]);
    const bytes=Buffer.from(`OWNED-SFTP:${fixture.nonce}`),source=join(fixture.directory,'source'),returned=join(fixture.directory,'returned');
    await writeFile(source,bytes,{mode:0o600,flag:'wx'});
    const transfer=await fixture.sftp();
    transfer.child.stdin!.end(`put ${source} upload\nget upload ${returned}\nrm upload\nbye\n`);
    await transfer.finish('owned companion SFTP roundtrip',5000);
    expect(await readFile(returned)).toEqual(bytes);
    const client=await fixture.client();
    client.child.stdin!.end(`${fixture.challenge}\nexit\n`);
    const output=await client.finish('owned long-lived companion shell',5000);
    expect(output.includes(fixture.prompt) && output.includes(fixture.expected)).toBe(true);
  } finally {await fixture.stop();}
  expect(await listening(fixture.port)).toBe(false);
  await expect(stat(fixture.directory)).rejects.toMatchObject({code:'ENOENT'});
}

test.skipIf(process.platform!=='linux')('companion fixture isolates exec, SFTP and interactive shell without preinstalled tools',()=>verifyCompanionFixture(false),15_000);

test('tmux SFTP refuses a fixture without its isolated pinned tmux',async()=>{
  await expect(SshFixture.start(undefined,{tmuxSftp:true})).rejects.toThrow('isolated pinned tmux');
  await expect(SshFixture.start(undefined,{tmuxSftp:true,tmuxBinary:'/owned/tmux'})).rejects.toThrow('isolated pinned tmux');
  await expect(SshFixture.start(undefined,{tmuxSftp:true,tmuxBinary:'/owned/tmux',privateTtyGroup:true})).rejects.toThrow('isolated pinned tmux');
});

test.skipIf(process.platform!=='linux' || process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_TMUX || !process.env.LAZYSH_TEST_AGENT_BIN)('owned launcher keeps its worktree and reporting agent in the private namespace',async()=>{
  const fixture=await TmuxFixture.start(process.env.LAZYSH_TEST_TMUX,process.env.LAZYSH_TEST_AGENT_BIN,'tmux',false,true);
  try {
    const directory=fixture.ssh.directory,repository=join(directory,'launch','repo'),worktree=join(userInfo().homedir,'dev','.worktrees',`owned-${fixture.ssh.nonce}`);
    const source=join(directory,'sftp-source'),returned=join(directory,'sftp-returned');
    await writeFile(source,'owned',{mode:0o600,flag:'wx'});
    const transfer=await fixture.ssh.sftp();transfer.child.stdin!.end(`put ${source} upload\nget upload ${returned}\nrm upload\nbye\n`);
    await transfer.finish('owned launcher SFTP',5000);expect(await readFile(returned,'utf8')).toBe('owned');
    const outside=join(process.cwd(),`owned-sftp-${fixture.ssh.nonce}`);
    await writeFile(outside,'outside',{mode:0o600,flag:'wx'});
    try {
      const denied=await fixture.ssh.sftp();denied.child.stdin!.end(`get ${outside} ${returned}\nbye\n`);
      await expect(denied.finish('owned launcher outside refusal',5000)).rejects.toThrow();
      expect(await readFile(returned,'utf8')).toBe('owned');
    } finally {await unlink(outside);}
    const command=await fixture.ssh.client(true,`git -C '${repository}' worktree add -b owned -- '${worktree}' main && tmux -L default new-window -t '=owned-tmux:' -n agent -c '${worktree}' -- codex test-prompt`);
    await command.finish('owned launcher start',10000);
    expect(await stat(join(directory,'dev','.worktrees',`owned-${fixture.ssh.nonce}`)).then(value=>value.isDirectory())).toBe(true);
    const list=new OwnedProcess('git',['-C',repository,'worktree','list','--porcelain'],directory,{PATH:'/usr/bin:/bin',HOME:directory});
    expect(await list.finish('owned worktree readback',5000)).toContain(`worktree ${worktree}\n`);
    const deadline=performance.now()+10000;let seen=false;
    while(performance.now()<deadline && !seen) {
      const report=await readFile(join(directory,'launch-reports'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
      const match=/^([0-9a-f-]{36}) (%[0-9]+)\n$/.exec(report);
      const snapshot=await fixture.ssh.client(true,'lazysh-agent snapshot');
      const result=JSON.parse(await snapshot.finish('owned launcher snapshot',5000)) as {sessions:{sessionId:string;paneId:string;agent:string}[]};
      seen=!!match && result.sessions.some(row=>row.sessionId===match[1] && row.paneId===match[2] && row.agent.toLowerCase()==='codex');
      if(!seen)await Bun.sleep(100);
    }
    expect(seen).toBe(true);
    const {agentReports,tmuxWindows}=await import('../apps/client/mobile-e2e/support/agentHost');
    const endpoint={directory} as import('../apps/client/mobile-e2e/support/hosts').Endpoint;
    const reports=await agentReports(endpoint);
    expect(reports).toHaveLength(1);
    expect(await tmuxWindows(endpoint)).toContainEqual(expect.objectContaining({path:worktree,paneId:reports[0].paneId}));
  } finally {await fixture.stop();}
  await expect(stat(fixture.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},30000);

test.skipIf(process.platform!=='linux')('installed companion evidence rejects wrong bytes, public mode, links and staging residue',async()=>{
  const fixture=await SshFixture.start(undefined,{companion:true});
  const parent=join(fixture.directory,'data/lazysh/companion'),path=join(parent,'lazysh-agent');
  const bytes=Buffer.from("#!/bin/sh\nprintf 'lazysh-agent 1.2.3\\n'\n");
  const evidence:PublishedCompanion={releaseId:1,assetId:2,version:'1.2.3',source:'a'.repeat(40),name:'owned-test',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  try {
    await mkdir(parent,{recursive:true,mode:0o700});await writeFile(path,bytes,{mode:0o700,flag:'wx'});
    const first=await installedCompanion(fixture,evidence);
    expect((await installedCompanion(fixture,evidence)).identity).toEqual(first.identity);
    await expect(installedCompanion(fixture,{...evidence,sha256:'0'.repeat(64)})).rejects.toThrow();
    await chmod(path,0o744);await expect(installedCompanion(fixture,evidence)).rejects.toThrow();await chmod(path,0o700);
    const alternate=join(parent,'owned-version');await writeFile(alternate,bytes,{mode:0o700,flag:'wx'});
    await unlink(path);await symlink(alternate,path);await expect(installedCompanion(fixture,evidence)).rejects.toThrow();
    expect(await readFile(alternate)).toEqual(bytes);
    await unlink(path);await writeFile(path,bytes,{mode:0o700,flag:'wx'});
    await mkdir(join(fixture.directory,'.lazysh-install-owned'),{mode:0o700});
    await expect(installedCompanion(fixture,evidence)).rejects.toThrow();
  } finally {await fixture.stop();}
},15_000);

test.skipIf(process.platform!=='linux')('owned server teardown retires an admitted interactive shell and client',async()=>{
  const fixture=await SshFixture.start();
  const client=await fixture.client();
  let shellPid=0;
  try {
    client.child.stdin!.write(`printf 'OWNED:%s\\n' "$$"; sleep 120\n`);
    const deadline=performance.now()+3000;
    while(!shellPid) {
      const match=client.stdout.match(/OWNED:([0-9]+)/);
      if(match)shellPid=Number(match[1]);
      else {expect(performance.now()).toBeLessThan(deadline);await Bun.sleep(10);}
    }
    await fixture.stop();
    await expect(client.finish('server disconnect',3000)).rejects.toThrow('Owned fixture failed: server disconnect');
    const stopped=()=>{try{process.kill(shellPid,0);return false;}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return true;throw error;}};
    const retired=performance.now()+3000;
    while(!stopped()&&performance.now()<retired)await Bun.sleep(10);
    expect(stopped()).toBe(true);
  } finally {await client.stop();await fixture.stop();}
},10_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_SSH!=='1')('Android denied notification permission preserves SSH and opens system settings',async()=>{
  await androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,false,undefined,true);
},610_000);

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1')('owned namespaced SSH preserves host groups and rejects lost supervisor ownership',async()=>{
  const groups=await readFile('/etc/group');
  await verifyCompanionFixture(true);
  const fixture=await SshFixture.start(undefined,{privateTtyGroup:true});
  try {
    const client=await fixture.client();
    client.child.stdin!.end(`${fixture.challenge}\nexit\n`);
    const output=await client.finish('namespaced SSH challenge',5000);
    expect(output.includes(fixture.prompt)).toBe(true);
    expect(output.includes(fixture.expected)).toBe(true);
  } finally {await fixture.stop();}
  expect(await listening(fixture.port)).toBe(false);
  expect(await readFile('/etc/group')).toEqual(groups);
  const lost=await SshFixture.start(undefined,{privateTtyGroup:true});
  await lost.daemon.stop();
  await expect(lost.stop()).rejects.toThrow('Owned SSH root identity unavailable');
  expect(await listening(lost.port)).toBe(false);
  await expect(stat(lost.directory)).rejects.toMatchObject({code:'ENOENT'});
},15_000);

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1')('owned namespaced SSH Mosh witness attributes both receipts to the same live shell and UDP socket',async()=>{
  const binary=await realpath(process.env.LAZYSH_NATIVE_MOSH_SERVER??(await sshCommand('locate owned Mosh witness binary','sh',['-c','command -v mosh-server'])).trim());
  const fixture=await SshFixture.start(undefined,{privateTtyGroup:true,moshBinary:binary,observeMoshBootstraps:true});
  const observer=observeAndroidMoshBackground(fixture);
  let client:OwnedProcess|undefined;
  try {
    const binding='Mosh entry could not establish its selected display binding.';
    expect(await moshStartupFailure(binding,fixture.directory)).toEqual({stage:'display-binding',bootstrapAttempts:0});
    const output=`i=0; while test $i -lt 263; do printf '%01000d' 0; i=$((i+1)); done; printf '%s\\n' "$i" >${fixture.directory}/background-samples; `;
    const script=['before','after'].map(part=>(part==='after'?output:'')+`printf '%s %s\\n' "$$" "$(awk '{print $22}' /proc/$$/stat)" >${fixture.directory}/background-${part}.tmp; mv ${fixture.directory}/background-${part}.tmp ${fixture.directory}/background-${part}; while ! test -f ${fixture.directory}/background-${part}-ack; do sleep .1; done;`).join(' ')+' sleep 90';
    const command="'mosh-server' new -s -c 256 -p 60000:61000 -l 'LC_ALL=C.UTF-8' -- /bin/sh -c '"+script.replaceAll("'","'\\''")+"'";
    const bootstrap=await fixture.client(true,command);
    const connect=(await bootstrap.finish('owned Mosh witness bootstrap',5000)).match(/MOSH CONNECT ([0-9]+) ([A-Za-z0-9+/=]+)/);
    expect(connect!==null).toBe(true);
    expect(await moshStartupFailure(binding,fixture.directory)).toEqual({stage:'display-binding',bootstrapAttempts:1});
    client=new OwnedProcess('/usr/bin/script',['-q','-e','-c',`stty rows 24 cols 80; exec mosh-client 127.0.0.1 ${connect![1]}`,'/dev/null'],undefined,{...process.env,TERM:'xterm-256color',MOSH_KEY:connect![2]},false);
    const deadline=performance.now()+5000;
    while(!await stat(join(fixture.directory,'background-after-ack')).catch(()=>false)) {
      observer.check();
      expect(performance.now()).toBeLessThan(deadline);await Bun.sleep(10);
    }
    await observer.assertVerified();
    await writeFile(join(fixture.directory,'mosh-bootstraps'),'bootstrap\nbootstrap\n');
    await expect(observer.assertVerified()).rejects.toThrow('Owned Mosh bootstrapped again');
  } finally {await observer.stop();try{await fixture.stop();}finally{await client?.stop();}}
},15_000);

// The device half is a shell command in a live Mosh terminal plus an SSH connection through the relay; here
// a real mosh-client and ssh clients stand in for it, so the host witness runs against real daemons.
const uploadRecoveryScenarios:[string,{closed?:'create',quiet?:'create',uploaded?:'rewrite',bytes?:number},string?][]=[
  ['accepts an explicit upload after the manual reconnect and a quiet interval',{}],
  ['refuses a destination created while the SSH control is closed',{closed:'create'},'before the manual reconnect'],
  ['refuses an upload made by the reconnect itself',{quiet:'create'},'without an explicit Upload'],
  ['refuses a file rewritten after its upload completed',{uploaded:'rewrite'},'changed after it completed'],
  ['refuses a file that never reached the expected size',{bytes:1},'incomplete'],
];
for(const [title,mutations,failure] of uploadRecoveryScenarios)test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1')(`owned namespaced SSH upload recovery witness ${title}`,async()=>{
  const binary=await realpath(process.env.LAZYSH_NATIVE_MOSH_SERVER??(await sshCommand('locate owned Mosh witness binary','sh',['-c','command -v mosh-server'])).trim());
  const fixture=await SshFixture.start(undefined,{privateTtyGroup:true,moshBinary:binary,observeMoshBootstraps:true});
  const relay=await OwnedSshRelay.start(fixture.port),relayPort=relay.port,name=`owned-recovery-${fixture.nonce}.png`,destination=join(fixture.directory,name);
  const witness=observeAndroidUploadRecovery(fixture,relay,name),image=Buffer.alloc(4096,7);
  const until=async(done:()=>boolean|Promise<boolean>,stage:string)=>{
    const deadline=performance.now()+10_000;
    while(!await done()){witness.check();expect(performance.now(),stage).toBeLessThan(deadline);await Bun.sleep(10);}
  };
  const present=(path:string)=>stat(path).then(()=>true,()=>false);
  const clients:OwnedProcess[]=[];
  try {
    const control=await fixture.client(true,undefined,relayPort);clients.push(control);
    await until(()=>control.stdout.includes(fixture.prompt),'app SSH stream through the relay');
    const receipt=`printf '%s %s\\n' "$$" "$(awk '{print $22}' /proc/$$/stat)" >${fixture.directory}/upload-control.tmp; mv ${fixture.directory}/upload-control.tmp ${fixture.directory}/upload-control; while ! test -f ${fixture.directory}/upload-control-ack; do sleep .1; done; printf 'CONTROL_%s_CLOSED\\n' ${fixture.nonce}; sleep 90`;
    const bootstrap=await fixture.client(true,"'mosh-server' new -s -c 256 -p 60000:61000 -l 'LC_ALL=C.UTF-8' -- /bin/sh -c '"+receipt.replaceAll("'","'\\''")+"'");
    const connect=(await bootstrap.finish('owned Mosh recovery bootstrap',5000)).match(/MOSH CONNECT ([0-9]+) ([A-Za-z0-9+/=]+)/);
    expect(connect!==null).toBe(true);
    const terminal=new OwnedProcess('/usr/bin/script',['-q','-e','-c',`stty rows 24 cols 80; exec mosh-client 127.0.0.1 ${connect![1]}`,'/dev/null'],undefined,{...process.env,TERM:'xterm-256color',MOSH_KEY:connect![2]});
    clients.push(terminal);
    await until(()=>present(join(fixture.directory,'upload-control')),'device receipt');
    await until(()=>present(join(fixture.directory,'upload-control-ack')),'host closure acknowledged');
    // Only the app's SSH stream closed: its client ends, the listeners stay, and the Mosh shell prints on.
    await expect(control.finish('closed SSH control',3000)).rejects.toThrow('Owned fixture failed: closed SSH control');clients.shift();
    expect(relay.listening).toBe(true);expect(await listening(fixture.port)).toBe(true);expect(relay.active).toBe(0);
    await until(()=>terminal.stdout.includes(`CONTROL_${fixture.nonce}_CLOSED`),'Mosh terminal after the SSH closure');
    if(mutations.closed)await writeFile(destination,image,{flag:'wx'});
    else {
      // The manual reconnect is a new SSH connection through the same relay.
      const reconnect=await fixture.client(true,undefined,relayPort);clients.push(reconnect);
      await until(()=>reconnect.stdout.includes(fixture.prompt),'manual reconnect through the relay');
      await Bun.sleep(200);
      if(mutations.quiet)await writeFile(destination,image,{flag:'wx'});
      else {
        await Bun.sleep(UPLOAD_RECOVERY_QUIET_MS+300);
        await writeFile(destination,image,{flag:'wx'});
        await Bun.sleep(200);
        if(mutations.uploaded)await writeFile(destination,Buffer.alloc(image.length,9));
      }
    }
    if(failure) {
      // The witness polls every 20 ms; give it time to see the mutation before asking for its verdict.
      await Bun.sleep(100);
      await expect(witness.assertVerified(mutations.bytes??image.length)).rejects.toThrow(failure);
    } else {
      await witness.assertVerified(image.length);
      expect((await readFile(destination)).equals(image)).toBe(true);
    }
  } finally {
    await witness.stop();
    const failures:unknown[]=[];
    for(const step of [...clients.map(client=>()=>client.stop()),()=>relay.stop(),()=>fixture.stop()])try{await step();}catch(error){failures.push(error);}
    if(failures.length)throw new AggregateError(failures,'Owned upload recovery cleanup failed');
    expect(await listening(relayPort)).toBe(false);expect(await listening(fixture.port)).toBe(false);
    await expect(stat(fixture.directory)).rejects.toMatchObject({code:'ENOENT'});
  }
},30_000);

test.skipIf(process.platform!=='linux')('lost foreground sshd ownership fails explicitly while still removing its private directory',async()=>{
  const fixture=await SshFixture.start();
  await fixture.daemon.stop();
  await expect(fixture.stop()).rejects.toThrow('Owned SSH root identity unavailable');
  await expect(stat(fixture.directory)).rejects.toMatchObject({code:'ENOENT'});
},5000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_SSH!=='1')('actual Android app performs explicit trust and authenticated interactive SSH',async()=>{
  await androidSshAcceptance();
},610_000);

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_AGENT_BIN)('owned namespaced SSH preflights synthetic recorded Codex and OpenCode conversations',async()=>{
  const root=join(import.meta.dir,'..'),source=process.env.LAZYSH_TEST_AGENT_BIN;
  const bytes=await recordedCompanionBytes(source),fixture=await SshFixture.start(undefined,{companion:true});
  let recorded:Awaited<ReturnType<typeof prepareRecordedConversation>>|undefined,primary=false;
  try {
    recorded=await prepareRecordedConversation(fixture,root,bytes);
    const companion=join(fixture.directory,'data/lazysh/companion/lazysh-agent');
    for(const include of [false,true]) {
      const read=await fixture.client(true,`'${companion}' transcript --agent codex --path '${recorded.metadata.imagePath}' --view records${include?' --inline-images':''}`);
      const page=JSON.parse(await read.finish('owned recorded image preflight',5000));
      const previews=page.messages.flatMap((message:{blocks:{imagePreview?:{width:number;height:number}}[]})=>message.blocks.flatMap(block=>block.imagePreview?[block.imagePreview]:[]));
      expect(previews.map((image:{width:number;height:number})=>[image.width,image.height])).toEqual(include?[[32,16]]:[]);
    }
    const specification=JSON.parse(await readFile(join(root,'apps/agent/tests/fixtures/recorded-conversations.json'),'utf8'));
    expect(recorded.metadata.provenance).toBe('synthetic');
    expect(recorded.metadata.sources.map(item=>item.agent).join(',')).toBe('codex,opencode,opencode');
    expect(JSON.stringify(recorded.metadata.sources.map(item=>item.sessionId))===JSON.stringify([specification.codexThreadId,specification.opencodeSessions.v1,specification.opencodeSessions.v2])).toBe(true);
    expect((await recordedCompanionBytes(source)).equals(bytes)).toBe(true);
  } catch(error){primary=true;throw error;}
  finally {
    await androidSshCleanup(primary,[['fixture-file',async()=>{await recorded?.verify();}],['SSH',()=>fixture.stop()]]);
  }
  expect(await listening(fixture.port)).toBe(false);
  await expect(stat(fixture.directory)).rejects.toMatchObject({code:'ENOENT'});
},65_000);

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_AGENT_BIN)('owned namespaced SSH holds the installed companion while a newer release is published',async()=>{
  const bytes=await recordedCompanionBytes(process.env.LAZYSH_TEST_AGENT_BIN!),fixture=await SshFixture.start(undefined,{companion:true,privateTtyGroup:true});
  try {
    const parent=join(fixture.directory,'data/lazysh/companion'),path=join(parent,'lazysh-agent');
    await mkdir(parent,{recursive:true,mode:0o700});await writeFile(path,bytes,{mode:0o700,flag:'wx'});
    const read=await fixture.client(true,`'${path}' auto-update status`);
    expect(JSON.parse(await read.finish('owned companion update policy',5000))).toMatchObject({policy:'off',nextCheckAt:null});
  } finally {await fixture.stop();}
},15_000);

/** The namespaced SSH fixture with the current-source companion where the client installs it. */
async function companionFixture(agent:string) {
  const bytes=await recordedCompanionBytes(agent),fixture=await SshFixture.start(undefined,{companion:true,privateTtyGroup:true});
  const companion=join(fixture.directory,'data/lazysh/companion/lazysh-agent');
  try {await mkdir(join(fixture.directory,'data/lazysh/companion'),{recursive:true,mode:0o700});await writeFile(companion,bytes,{flag:'wx',mode:0o700});}
  catch(error){await androidSshCleanup(true,[['SSH',()=>fixture.stop()]]);throw error;}
  return {fixture,companion};
}

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_AGENT_BIN)('owned namespaced SSH preflights the Android board hooks and drops the aged report when the companion reads',async()=>{
  const {fixture,companion}=await companionFixture(process.env.LAZYSH_TEST_AGENT_BIN!);
  let primary=false;
  try {
    await prepareAgentBoardHooks(fixture.directory);
    // What the device types: the script runs the real hook commands, then dates the aged report back.
    await (await fixture.client(true,'sh "$HOME/board"')).finish('owned Android board hooks',20_000);
    const stored=await sshCommand('owned stored board reports','python3',['-I','-c','import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute("SELECT group_concat(session_id) FROM (SELECT session_id FROM sessions ORDER BY session_id)").fetchone()[0])',join(fixture.directory,'state/events.sqlite3')]);
    expect(stored.trim()).toBe('board-aged,board-alpha,board-beta,board-delta');
    const snapshot=JSON.parse(await (await fixture.client(true,`'${companion}' snapshot`)).finish('owned Android board snapshot',10_000));
    expect(snapshot.sessions.map((row:{sessionId:string;state:string;eventCount:number})=>`${row.sessionId}:${row.state}:${row.eventCount}`).sort()).toEqual(['board-alpha:done:3','board-beta:needs_attention:1','board-delta:working:1']);
  } catch(error){primary=true;throw error;}
  finally {await androidSshCleanup(primary,[['SSH',()=>fixture.stop()]]);}
},65_000);

test.skipIf(process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_ZELLIJ || !process.env.LAZYSH_TEST_HERDR_STOCK)('owned namespaced SSH preflights the Android waiting hooks in real Zellij and Herdr panes and answers each by its listed pane',async()=>{
  const {fixture,companion}=await companionFixture(process.env.LAZYSH_TEST_AGENT_BIN!);
  let primary=false;
  try {
    await prepareAgentBoardHooks(fixture.directory,agentBoardMultiplexers());
    // What the device types; the hooks and both private servers keep running after the script returns.
    await (await fixture.client(true,'sh "$HOME/approvals" </dev/null >/dev/null 2>&1')).finish('owned Android waiting hooks',60_000);
    type Request={id:string;expectedHash:string;sessionId:string;paneId:string|null};
    const listed=async()=>(JSON.parse(await (await fixture.client(true,`'${companion}' approval-list`)).finish('owned approval list',10_000)).requests as Request[]);
    let requests:Request[]=[];
    for(let attempt=0;requests.length<5;attempt++) {
      if(attempt>=240)throw new Error(`Waiting hooks were not listed: ${JSON.stringify(requests)}`);
      await Bun.sleep(250);requests=await listed();
    }
    const pane=Object.fromEntries(requests.map(request=>[request.sessionId,request.paneId]));
    expect([pane['approval-allow'],pane['approval-deny'],pane['approval-host']]).toEqual(['%7','%8','%9']);
    expect(pane['approval-zellij']).toMatch(new RegExp(`^zellij:${zellijSession}:[0-9]+$`));
    expect(pane['approval-herdr']).toMatch(/^herdr:[A-Za-z0-9._-]+:w[0-9A-Z]+:p[0-9A-Z]+$/);
    const resolve=(request:Request,decision:string,paneId:string|null)=>fixture.client(true,`'${companion}' approval-resolve --id '${request.id}' --expected-hash '${request.expectedHash}' --session-id '${request.sessionId}' ${paneId?`--pane-id '${paneId}'`:''} --decision ${decision}`).then(client=>client.finish('owned approval answer',10_000));
    const byName=(name:string)=>requests.find(request=>request.sessionId===`approval-${name}`)!;
    // Another live pane cannot answer a Zellij or Herdr request, and it stays pending.
    await expect(resolve(byName('zellij'),'allow',pane['approval-herdr'])).rejects.toThrow();
    await expect(resolve(byName('herdr'),'deny',pane['approval-zellij'])).rejects.toThrow();
    expect((await listed()).length).toBe(5);
    for(const [name,decision] of [['allow','allow'],['deny','deny'],['zellij','allow'],['herdr','deny']] as const)await resolve(byName(name),decision,pane[`approval-${name}`]);
    // The host then ends the fifth hook, so nothing is left to answer.
    for(let attempt=0;(await listed()).length>0;attempt++) {
      if(attempt>=240)throw new Error('The host-ended hook stayed listed');
      await Bun.sleep(250);
    }
    await agentBoardDecisions(fixture.directory);
  } catch(error){primary=true;throw error;}
  finally {await androidSshCleanup(primary,[['SSH',()=>fixture.stop()]]);}
},180_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_RECORDED!=='1')('actual Android recorded Codex and OpenCode conversations preserve their original SSH terminal',async()=>{
  await androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,true);
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_DPAD!=='1')('actual Android packaged D-pad pans one held native pointer and stops its original SSH receiver',async()=>{
  await androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,true);
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_IME!=='1')('actual Android packaged terminal sends native IME transactions once through its original SSH receiver',async()=>{
  await androidSshAcceptance(undefined,undefined,false,false,false,false,false,true);
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_ATTACHMENTS!=='1')('actual Android manual Mosh attachment uploads a large valid PNG and preserves a pre-existing destination',async()=>{
  await androidSshAcceptance(undefined,undefined,false,false,false,false,true);
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_SSH!=='1')('actual Android Mosh survives busy background with the same owned shell and releases its last worker',async()=>{
  await androidSshAcceptance(undefined,undefined,false,true);
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_COMPANION!=='1')('actual Android app installs and reuses the verified public companion through its UI',async()=>{
  await androidSshAcceptance(undefined,undefined,true);
},610_000);

// The owned fixture stops after the acceptance; a cleanup failure never replaces its original error.
async function ownedAndroidAcceptance(stage:'Herdr'|'tmux'|'Zellij',owned:{stop():Promise<void>},run:()=>Promise<void>) {
  let primary=false;
  try {await run();}
  catch(error){primary=true;throw error;}
  finally {await androidSshCleanup(primary,[[stage,()=>owned.stop()]]);}
}

// Real tools are explicit; ordinary host checks never download or guess a binary.
for(const mosh of [false,true]) {
test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN || (mosh && !process.env.LAZYSH_NATIVE_MOSH_SERVER))(`owned Herdr ${mosh?'Mosh':'SSH'} exec reads its real companion transcript in the private namespace`,async()=>{
  const owned=await HerdrFixture.start(herdrTools(),mosh?process.env.LAZYSH_NATIVE_MOSH_SERVER:undefined);
  let primary=false;
  try {
    if(mosh) {
      const server=await owned.ssh.client(true,'mosh-server --version');
      expect(await server.finish('owned copied Mosh executable',5000)).toContain('mosh-server (mosh 1.4.0)');
    }
    const companion=await owned.ssh.client(true,'lazysh-agent transcript --agent claude --path='+owned.transcript+' --offset 0');
    const value=JSON.parse(await companion.finish('owned real companion transcript',5000));
    expect(value.schemaVersion).toBe(1);expect(value.agent).toBe('claude');expect(value.messages).toHaveLength(1);
    expect(JSON.stringify(value.messages)).toContain(owned.record);
    const listing=await owned.ssh.client(true,'herdr session list --json');
    expect(await listing.finish('owned real Herdr discovery',5000)).toContain(owned.name);
    // The SSH fixture outlasts the board keep-awake route with the companion budget; the Mosh fixture keeps the plain 90 s shell.
    expect(await readFile(join(owned.ssh.directory,'sshd_config'),'utf8')).toContain(`timeout --kill-after=1s ${mosh?90:600}s`);
    const snapshot=JSON.parse(await owned.run(['api','snapshot'])).result.snapshot;
    const {agent,history}=owned.metadata();
    const remote=await owned.ssh.client(true,`herdr --session '${owned.name}' api snapshot`);
    const remoteSnapshot=JSON.parse(await remote.finish('owned SSH-visible Herdr snapshot',5000)).result?.snapshot;
    expect(remoteSnapshot?.focused_pane_id===agent.paneId
      && remoteSnapshot?.agents?.length===1 && remoteSnapshot?.panes?.some((pane:Record<string,unknown>)=>
        pane.pane_id===agent.paneId && pane.terminal_id===agent.terminalId
        && pane.workspace_id===agent.workspaceId && pane.tab_id===agent.tabId)
      && remoteSnapshot.agents[0].terminal_id===agent.terminalId).toBe(true);
    const probe=await owned.ssh.client(true,`herdr --session '${owned.name}' api guarded`);
    probe.child.stdin!.end(JSON.stringify({id:'guard',method:'lazysh.guard.cancel_preparation',
      params:{boot:'0'.repeat(64),ownership:'0'.repeat(64),preparation:0}}));
    await expect(probe.finish('owned SSH-visible guard preflight',3000))
      .rejects.toThrow('Owned fixture failed: owned SSH-visible guard preflight; exit=1');
    let invalid=false;
    try {const response=JSON.parse(probe.stderr);invalid=response.id==='guard' && response.error?.code==='guard_invalid';}catch{/* Closed unavailable, never retain peer output. */}
    expect(probe.stdout==='').toBe(true);
    expect(invalid).toBe(true);
    expect(snapshot.agents).toHaveLength(1);
    expect(snapshot.agents[0]).toMatchObject({agent:'codex',agent_status:'unknown',terminal_id:agent.terminalId,
      workspace_id:agent.workspaceId,tab_id:agent.tabId,pane_id:agent.paneId});
    expect(snapshot.panes.find((pane:{pane_id:string})=>pane.pane_id===agent.paneId)).toMatchObject({
      terminal_id:agent.terminalId,workspace_id:agent.workspaceId,tab_id:agent.tabId});
    const reports=await owned.ssh.client(true,'lazysh-agent snapshot --limit 50');
    const board=JSON.parse(await reports.finish('owned empty companion reports',5000));
    expect(board).toMatchObject({schemaVersion:1,liveAgents:{processes:expect.any(Array)}});
    expect(board.sessions).toEqual([]);
    expect(['available','truncated']).toContain(board.liveAgents.status);
    expect(history?.paneId).not.toBe(agent.paneId);
    expect(snapshot.focused_pane_id).toBe(agent.paneId);
    expect(await owned.history()).toMatchObject({offset:0,newTail:true});
    await expect(owned.expectHistoryScrolled()).rejects.toThrow('Owned remote history did not scroll and restore');
    // This controls only the real host readback contract, never the native swipe oracle.
    await owned.run(['tab','focus',history!.tabId]);
    const client=new OwnedProcess('/usr/bin/script',['-q','-e','-f','-c',
      `stty rows 24 cols 80; exec '${owned.ssh.directory}/bin/herdr' --session '${owned.name}'`,'/dev/null'],
      owned.ssh.directory,owned.ssh.environment,false);
    let attachPrimary=false;
    try {
      const deadline=performance.now()+3000;
      while((await owned.history()).rows!==23) {
        expect(performance.now()).toBeLessThan(deadline);
        if(!await client.liveIdentity())throw new Error('Owned Herdr attach client closed');
        await Bun.sleep(10);
      }
      expect(await owned.history(8)).toMatchObject({offset:8,newTail:false});
      await owned.run(['tab','focus',agent.tabId]);await owned.expectHistoryScrolled();
      await owned.run(['tab','focus',history!.tabId]);
      await expect(owned.expectHistoryScrolled()).rejects.toThrow('Owned remote history did not scroll and restore');
      expect(await owned.history()).toMatchObject({offset:8,newTail:false});
    } catch(error){attachPrimary=true;throw error;}
    finally {
      try{await client.stop();}
      catch(error){
        await reportOwnedTeardownFailure(client,'attach-stop');
        if(!attachPrimary)throw error;
        try{console.error('Owned attach cleanup failed after primary failure');}catch{/* Preserve primary. */}
      }
    }
    expect(await owned.history()).toMatchObject({offset:8,newTail:false});
    await owned.run(['tab','focus',agent.tabId]);await owned.expectHistoryScrolled();
    await expect(owned.history(513)).rejects.toThrow('Owned history request invalid');
    // The Appium history case intentionally uses a toolbar key. A later worker must preserve those owned bytes, not expect an empty ledger.
    await owned.run(['pane','send-text',history!.paneId,'owned-prior-key']);
    const ledger=join(owned.ssh.directory,'scroll','received-bytes');
    const prior=Buffer.from('owned-prior-key');
    const until=performance.now()+3000;
    while(!(await readFile(ledger)).equals(prior)){expect(performance.now()).toBeLessThan(until);await Bun.sleep(10);}
    await expect(owned.history()).rejects.toThrow('Owned receiver bytes differ');
    expect(await owned.history(0,true)).toMatchObject({offset:0,newTail:true});
    expect(await readFile(ledger)).toEqual(prior);
    await owned.expectBytes(Buffer.alloc(0));
  } catch(error){primary=true;throw error;}
  finally {
    try{await owned.stop();}
    catch(error){
      if(!primary)throw error;
      try{console.error('Owned Herdr fixture cleanup failed after primary failure');}catch{/* Preserve primary. */}
    }
  }
  expect(await listening(owned.ssh.port)).toBe(false);
  await expect(stat(owned.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},15_000);
}

// A real outer mouse packet must reach the independently observed raw history pane.
// These coordinates compare the phone's candidate row with a central pane-body row;
// neither the synthetic agent report nor a local wheel counter proves this route.
test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)
  .each([{cols:50,row:6},{cols:50,row:12},{cols:80,row:6},{cols:80,row:12}])('owned guarded Herdr mouse route at %j',async({cols,row})=>{
  const owned=await HerdrFixture.start(herdrTools());
  let client:OwnedProcess|undefined,primary:unknown;
  // Begin closed capture recognizer: never retain PTY text or guard-frame bytes.
  const capture=(()=>{
    const sequences=['\x1b[?1000h','\x1b[?1000l','\x1b[?1002h','\x1b[?1002l','\x1b[?1003h','\x1b[?1003l'];
    const modes:(boolean|null)[]=[null,null,null];
    let prefix='',available=true;
    const write=(chunk:Buffer)=>{
      try {
        if(!Buffer.isBuffer(chunk)){available=false;prefix='';return;}
        for(const byte of chunk){
          const next=prefix+String.fromCharCode(byte),matched=sequences.indexOf(next);
          if(matched>=0){modes[Math.floor(matched/2)]=matched%2===0;prefix='';}
          else prefix=sequences.some(sequence=>sequence.startsWith(next))?next:byte===27?'\x1b':'';
        }
      } catch {available=false;prefix='';}
    };
    return {write,enabled:()=>available && modes.some(mode=>mode===true),
      sample:()=>({state:!available?'unavailable':modes.some(mode=>mode!==null)?'observed':'unknown',
        normal:modes[0],drag:modes[1],motion:modes[2]})};
  })();
  // End closed capture recognizer.
  try {
    const {history}=owned.metadata();
    await owned.run(['tab','focus',history!.tabId]);
    client=new OwnedProcess('/usr/bin/script',['-q','-e','-f','-c',
      `stty rows 24 cols ${cols}; exec '${owned.ssh.directory}/bin/herdr' --session '${owned.name}' --guarded-attach`,'/dev/null'],
      owned.ssh.directory,owned.ssh.environment,false);
    client.child.stdout!.on('data',capture.write);
    const deadline=performance.now()+3000;
    while(true){
      if(!await client.liveIdentity())throw new Error('Owned mouse client retired before admission');
      const sample=await owned.history();
      // No raw PTY output is retained. Measured history capacity admits row 12
      // inside any contiguous body interval within the actual 24-row terminal.
      if(capture.enabled() && sample.rows>0 && sample.rows<24 && 12>24-sample.rows && 12<=sample.rows)break;
      if(performance.now()>=deadline)throw new Error('Owned mouse capture or history geometry unavailable');
      await Bun.sleep(10);
    }
    expect(await owned.history()).toMatchObject({offset:0,newTail:true});
    client.child.stdin!.write(`\x1b[<64;${Math.ceil(cols/2)};${row}M`);
    while(true){
      const sample=await owned.history();
      if(sample.offset>0 && !sample.newTail && sample.oldRows>0)break;
      if(performance.now()>=deadline){
        if(row===6)break; // Candidate chrome/header hit is an observation, never a required pane scroll.
        throw new Error('Owned body mouse packet did not advance remote history');
      }
      if(!await client.liveIdentity())throw new Error('Owned mouse client retired during observation');
      await Bun.sleep(10);
    }
    // history() additionally verifies the unchanged receiver birth and zero bytes.
    console.error('Owned mouse observation '+JSON.stringify({cols,row,capture:capture.sample(),history:await owned.historyDiagnostic()}));
    await owned.expectBytes(Buffer.alloc(0));
  } catch(error){primary=error;
    try{console.error('Owned mouse failure '+JSON.stringify({cols,row,capture:capture.sample(),history:await owned.historyDiagnostic()}));}catch{/* Keep original verdict. */}
  } finally {
    try{client?.child.stdout?.off('data',capture.write);}catch{primary??=new Error('Owned capture observer cleanup unavailable');}
    const failures=await Promise.allSettled([client?.stop()]);
    try{await owned.stop();}catch(error){primary??=error;}
    for(const result of failures)if(result.status==='rejected')primary??=result.reason;
  }
  if(primary)throw primary;
  expect(await listening(owned.ssh.port)).toBe(false);
  await expect(stat(owned.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},15_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_HERDR!=='1').each(['ssh','mosh'] as const)('actual Android WebView explicitly confirms and sends to its original guarded Herdr receiver over %s',async transport=>{
  const moshBinary=transport==='mosh'?process.env.LAZYSH_NATIVE_MOSH_SERVER:undefined;
  if(transport==='mosh' && !moshBinary)throw new Error('Explicit pinned Mosh server required for Android Herdr entry');
  const owned=await HerdrFixture.start(herdrTools(),moshBinary);
  await ownedAndroidAcceptance('Herdr',owned,()=>androidSshAcceptance(undefined,owned,false,false,transport==='mosh'));
},610_000);


for(const [flag,title] of [
  ['LAZYSH_ANDROID_UI_HERDR_NAVIGATION','actual Android two-display stock Herdr navigation keeps the selected display and sends zero receiver bytes'],
  ['LAZYSH_ANDROID_UI_NATIVE_HERDR','actual Android native terminal follows stock Herdr navigation on two displays'],
]) {
  test.skipIf(process.env[flag]!=='1')(title,async()=>{
    const owned=await HerdrFixture.start(herdrTools(),undefined,true);
    await ownedAndroidAcceptance('Herdr',owned,()=>androidSshAcceptance(undefined,owned,false,false,false,true));
  },610_000);
}

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_HERDR!=='1')('actual Android native terminal scrolls guarded Herdr history with one finger',async()=>{
  const owned=await HerdrFixture.start(herdrTools('LAZYSH_TEST_HERDR_GUARDED'));
  await ownedAndroidAcceptance('Herdr',owned,()=>androidSshAcceptance(undefined,owned));
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_HERDR_NAVIGATION!=='1')('actual Android stock Herdr Chat sends only to its confirmed pane',async()=>{
  const owned=await HerdrFixture.start(herdrTools(),undefined,true);
  await ownedAndroidAcceptance('Herdr',owned,()=>androidSshAcceptance(undefined,owned,false,false,false,true,false,false,false,false,undefined,false,undefined,true));
},610_000);

// The same job and fixture: one saved-credential host and two instrumentation processes with a host force-stop between them.
test.skipIf(process.env.LAZYSH_ANDROID_UI_HERDR_NAVIGATION!=='1')('actual Android app restores the same stock Herdr display only on click after a force-stop and relaunch',async()=>{
  await androidForceStopRestoreAcceptance('herdr');
},1_200_000);

// Separate CI owner: only the pinned tmux fixture and packaged UI decide this verdict.
// The source-built companion lets a case open a synthetic transcript, send confirmed Chat input to the displayed pane and bind the Agent view to a reporting pane.
const tmuxCompanion=()=>{
  const agent=process.env.LAZYSH_TEST_AGENT_BIN;
  if(!agent)throw new Error('The tmux cases need the source-built companion in LAZYSH_TEST_AGENT_BIN');
  return agent;
};
const tmuxAcceptance=(owned:TmuxFixture)=>ownedAndroidAcceptance('tmux',owned,()=>androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,false,owned));
test.skipIf(process.env.LAZYSH_ANDROID_UI_TMUX!=='1')('actual Android tmux discovery, window controls, Jump To and detach keep the original remote panes',async()=>{
  await tmuxAcceptance(await TmuxFixture.start(undefined,tmuxCompanion()));
},610_000);

// The stand-in agent reports from its own tmux pane to the real companion; the packaged UI follows it as the Agent view does on desktop.
for(const [flavour,agent] of [['report','reporting'],['opencode','OpenCode']] as const) {
  test.skipIf(process.env.LAZYSH_ANDROID_UI_TMUX!=='1')(`actual Android Agent view follows a ${agent} agent pane across a mid-turn switch, a sent prompt, a typed prompt and Back`,async()=>{
    await tmuxAcceptance(await TmuxFixture.start(undefined,tmuxCompanion(),'tmux',flavour));
  },610_000);
}
test.skipIf(process.env.LAZYSH_ANDROID_UI_TMUX!=='1')('actual Android Agent view completes the scripted agent session',async()=>{
  await tmuxAcceptance(await TmuxFixture.start(undefined,tmuxCompanion(),'tmux','session'));
},610_000);

// Two waiting requests of the real companion, one from a non-current window's pane of the owned server and one from another server; the packaged UI taps Open terminal on each.
test.skipIf(process.env.LAZYSH_ANDROID_UI_TMUX!=='1')('actual Android Open terminal on an approval card selects the pane of the owned tmux server and nothing for another server',async()=>{
  await tmuxAcceptance(await TmuxFixture.start(undefined,tmuxCompanion(),'tmux',false,false,true));
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_TMUX!=='1')('actual Android native terminal runs the owned tmux window controls and clipboard consent',async()=>{
  const owned=await TmuxFixture.start();
  await ownedAndroidAcceptance('tmux',owned,()=>androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,false,owned));
},610_000);

test.skipIf(process.env.LAZYSH_ANDROID_UI_NATIVE_RMUX!=='1')('actual Android native terminal switches windows on the owned rmux display',async()=>{
  const owned=await TmuxFixture.start(undefined,undefined,'rmux');
  await ownedAndroidAcceptance('rmux',owned,()=>androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,false,owned));
},610_000);

// Separate CI owner: only the pinned Zellij fixture and packaged UI decide this verdict.
for(const [flag,title] of [
  ['LAZYSH_ANDROID_UI_ZELLIJ','actual Android Zellij discovery, session list, attach, numbered tabs and detach keep the original session and panes'],
  ['LAZYSH_ANDROID_UI_NATIVE_ZELLIJ','actual Android native terminal switches tabs on the owned Zellij display'],
]) {
  test.skipIf(process.env[flag]!=='1')(title,async()=>{
    const owned=await ZellijFixture.start();
    await ownedAndroidAcceptance('Zellij',owned,()=>androidSshAcceptance(undefined,undefined,false,false,false,false,false,false,false,false,undefined,false,owned));
  },610_000);
}

// The same Zellij job: one saved-credential host, Jump To to the second tab, and two instrumentation processes with a host force-stop between them.
test.skipIf(process.platform!=='linux' || process.env.LAZYSH_ANDROID_UI_ZELLIJ!=='1')('actual Android app restores the same Zellij session on its jumped-to tab only on click after a force-stop and relaunch',async()=>{
  await androidForceStopRestoreAcceptance('zellij');
},1_200_000);

test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned shared-navigation fixture binds three distinct zero-byte receiver identities',async()=>{
  const owned=await HerdrFixture.start(herdrTools(),undefined,true);
  try {
    expect(await readFile(join(owned.ssh.directory,'sshd_config'),'utf8')).toContain('timeout --kill-after=1s 600s');
    const {navigation}=owned.metadata();expect(navigation).toBeDefined();
    const targets=[navigation!.source,navigation!.shell,navigation!.agent];
    expect(new Set(targets.map(target=>target.terminalId)).size).toBe(3);
    expect(new Set(targets.map(target=>target.paneId)).size).toBe(3);
    expect(new Set(targets.map(target=>target.marker)).size).toBe(3);
    const snapshot=JSON.parse(await owned.run(['api','snapshot'])).result.snapshot;
    const metadata=owned.metadata(),sourcePane=snapshot.panes.find((pane:Record<string,unknown>)=>pane.pane_id===metadata.agent.paneId && pane.terminal_id===metadata.agent.terminalId);
    expect(metadata.agentContext).toBe([snapshot.workspaces.find((workspace:Record<string,unknown>)=>workspace.workspace_id===metadata.agent.workspaceId).label,snapshot.tabs.find((tab:Record<string,unknown>)=>tab.tab_id===metadata.agent.tabId && tab.workspace_id===metadata.agent.workspaceId).label,sourcePane.cwd].join(' / '));
    expect(snapshot.panes).toHaveLength(3);expect(snapshot.agents).toHaveLength(2);
    // The real server, not the fixture, names these states: the native cases must see a Working and a Needs attention agent.
    expect(Object.fromEntries(snapshot.agents.map((agent:Record<string,unknown>)=>[agent.pane_id,agent.agent_status]))).toEqual({[navigation!.source.paneId]:'working',[navigation!.agent.paneId]:'blocked'});
    for(const target of targets)expect(snapshot.panes.some((pane:Record<string,unknown>)=>pane.pane_id===target.paneId&&pane.terminal_id===target.terminalId&&pane.workspace_id===target.workspaceId&&pane.tab_id===target.tabId)).toBe(true);
    await owned.expectNavigationBytes();
  } finally {await owned.stop();}
  await expect(stat(owned.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},20_000);


test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned Herdr agents fixture reports sessions, delivers a prompt to the focused agent only and refuses the blocked one',async()=>{
  const owned=await HerdrFixture.start(herdrTools(),undefined,false,true);
  try {
    await owned.startAgents();
    const snapshot=JSON.parse(await owned.run(['api','snapshot'])).result.snapshot;
    const bySession=(id:string)=>snapshot.agents.find((row:{agent_session?:{value:string}})=>row.agent_session?.value===id);
    expect(snapshot.agents.map((row:{agent:string})=>row.agent).sort()).toEqual(['claude','codex','codex','codex']);
    expect(bySession(agentsFixture.codexSession).focused).toBe(true);
    expect(bySession(agentsFixture.blockedSession).agent_status).toBe('blocked');
    // The companion the app runs on the host reads the recorded conversation and the recorded account report, never a provider.
    const read=async(command:string)=>JSON.parse(await (await owned.ssh.client(true,command)).finish('owned companion read',15000));
    const conversation=await read(`lazysh-agent herdr-conversation --agent codex --session-id ${agentsFixture.codexSession}`);
    expect(conversation.messages.map((message:{blocks:{text:string}[]})=>message.blocks[0].text)).toEqual([agentsFixture.prompt,agentsFixture.reply]);
    const usage=await read('lazysh-agent account-usage');
    expect(usage.source).toBe('external_cli');
    expect(usage.report.primary).toBe('copilot');
    expect(usage.report.entries.map((entry:{id:string})=>entry.id)).toEqual(['anthropic','openai','copilot']);
    // Herdr's own agent prompt reaches the focused agent byte for byte and is refused for the one waiting for an answer.
    await owned.run(['agent','prompt',bySession(agentsFixture.codexSession).pane_id,'hello']);
    await owned.expectBytes(Buffer.from('hello\r'),join(owned.ssh.directory,agentsFixture.receiver,'received-bytes'));
    await expect(owned.run(['agent','prompt',bySession(agentsFixture.blockedSession).pane_id,'hello'])).rejects.toThrow();
    await owned.expectBytes(Buffer.alloc(0),join(owned.ssh.directory,agentsFixture.blockedReceiver,'received-bytes'));
  } finally {await owned.stop();}
  await expect(stat(owned.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},60_000);



test('Herdr panel readback admits one renamed workspace with a split, zoomed tab, a created tab and nothing else',()=>{
  const snapshot=(over:Record<string,unknown>={})=>({
    workspaces:[{workspace_id:'w1',label:'HERDR'},{workspace_id:'w3',label:'RENAMED'}],
    tabs:[{workspace_id:'w1',tab_id:'w1:t1',label:'one'},{workspace_id:'w3',tab_id:'w3:t1',label:'1'},{workspace_id:'w3',tab_id:'w3:t2',label:'TAB'}],
    panes:[{workspace_id:'w1',tab_id:'w1:t1',cwd:'/a'},{workspace_id:'w3',tab_id:'w3:t1',cwd:'/a'},{workspace_id:'w3',tab_id:'w3:t1',cwd:'/a'},{workspace_id:'w3',tab_id:'w3:t2',cwd:'/b'}],
    layouts:[{workspace_id:'w1',tab_id:'w1:t1',zoomed:false},{workspace_id:'w3',tab_id:'w3:t1',zoomed:true},{workspace_id:'w3',tab_id:'w3:t2',zoomed:false}],...over});
  expect(herdrPanelRows(snapshot(),'RENAMED','TAB')).toEqual({workspaceId:'w3',tabId:'w3:t1',paneCwds:['/a','/a'],createdTab:{tabId:'w3:t2',paneCwds:['/b']}});
  const [original]=snapshot().tabs.filter(value=>value.workspace_id==='w3');
  const without={tabs:[snapshot().tabs[0],original],panes:snapshot().panes.slice(0,3),layouts:snapshot().layouts.slice(0,2)};
  const bad:[string,Record<string,unknown>][]=[
    ['Owned Herdr panel workspace not observed',{workspaces:[{workspace_id:'w1',label:'HERDR'}]}],
    ['Owned Herdr panel workspace not observed',{workspaces:[{workspace_id:'w3',label:'RENAMED'},{workspace_id:'w4',label:'RENAMED'}]}],
    ['Owned Herdr panel topology changed',{panes:[snapshot().panes[1],snapshot().panes[3]]}],
    ['Owned Herdr panel topology changed',{tabs:[...snapshot().tabs,{workspace_id:'w3',tab_id:'w3:t3',label:'extra'}]}],
    ['Owned Herdr panel topology changed',{layouts:[]}],
    ['Owned Herdr panel topology changed',{layouts:[{workspace_id:'w3',tab_id:'w3:t3',zoomed:true},snapshot().layouts[2]]}],
    ['Owned Herdr panel zoom was not observed',{layouts:[{workspace_id:'w3',tab_id:'w3:t1',zoomed:false},snapshot().layouts[2]]}],
    // The state without the tab, a tab in the wrong workspace, a second tab with the typed label and a tab that split itself.
    ['Owned Herdr panel tab not observed',without],
    ['Owned Herdr panel tab not observed',{...without,tabs:[...without.tabs,{workspace_id:'w1',tab_id:'w1:t2',label:'TAB'}]}],
    ['Owned Herdr panel topology changed',{tabs:[...snapshot().tabs,{workspace_id:'w3',tab_id:'w3:t3',label:'TAB'}]}],
    ['Owned Herdr panel topology changed',{panes:[...snapshot().panes,{workspace_id:'w3',tab_id:'w3:t2',cwd:'/b'}]}],
  ];
  for(const [message,over] of bad)expect(()=>herdrPanelRows(snapshot(over),'RENAMED','TAB')).toThrow(message);
});

test('Herdr gesture readback requires both pane swipes, both tab swipes and the header pull in the labelled workspace',()=>{
  const snapshot={workspaces:[{workspace_id:'w3',label:'RENAMED'}],panes:[{workspace_id:'w3',tab_id:'w3:t1',pane_id:'w3:p1'},{workspace_id:'w1',tab_id:'w1:t1',pane_id:'w1:p1'}]};
  expect(herdrFocusIn({...snapshot,focused_pane_id:'w3:p1'},'RENAMED')).toBe('w3:t1/w3:p1');
  expect(herdrFocusIn({...snapshot,focused_pane_id:'w1:p1'},'RENAMED')).toBeUndefined();
  expect(herdrFocusIn({...snapshot,focused_pane_id:'w3:p1'},'MISSING')).toBeUndefined();
  const a='w3:t1/w3:p1',b='w3:t1/w3:p2',c='w3:t2/w3:p3';
  expect(herdrGestureFocusVerified([a,b,a,c,a,c,a])).toBe(true);
  // No pane movement, no tab swipes, no header pull, a long pull that also switched tabs, and panes that are really tabs.
  for(const history of [[],[a,c,a,c,a],[a,b,a,c,a],[a,b,a,c,a,c],[a,b,a,c,a,c,a,c],[a,c,a,b,a,b,a]])
    expect(herdrGestureFocusVerified(history)).toBe(false);
});

test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned Herdr host readback requires the panel create, rename, split down, zoom and new tab on the real server',async()=>{
  const owned=await HerdrFixture.start(herdrTools(),undefined,true);
  try {
    const created='ANDROID_CREATED_'+owned.ssh.nonce,renamed='ANDROID_RENAMED_'+owned.ssh.nonce,tab='ANDROID_TAB_'+owned.ssh.nonce;
    const snapshot=async()=>JSON.parse(await owned.run(['api','snapshot'])).result.snapshot;
    const workspace=async(label:string)=>(await snapshot()).workspaces.find((value:Record<string,string>)=>value.label===label)?.workspace_id as string;
    await expect(owned.verifyPanelActions(created,renamed,tab)).rejects.toThrow('Owned Herdr panel workspace not observed');
    // The exact commands the panel sends, each against the owned server only.
    await owned.run(['workspace','create','--no-focus','--label',created,'--cwd',owned.ssh.directory]);
    const id=await workspace(created);
    await owned.run(['workspace','rename',id,renamed]);
    await expect(owned.verifyPanelActions(created,renamed,tab)).rejects.toThrow('Owned Herdr panel topology changed');
    const pane=(await snapshot()).panes.find((value:Record<string,string>)=>value.workspace_id===id).pane_id as string;
    await owned.run(['pane','split','--pane',pane,'--direction','down','--cwd',owned.ssh.directory,'--no-focus']);
    await expect(owned.verifyPanelActions(created,renamed,tab)).rejects.toThrow('Owned Herdr panel zoom was not observed');
    // The phone's two pinches after the panel zoom: restored, then zoomed again, each read back while it holds.
    for(let toggle=0;toggle<3;toggle++) {
      await owned.observeZoom(renamed);
      expect(()=>owned.verifyPinchZoom()).toThrow('Owned Herdr pinch unzoom and zoom were not observed');
      await owned.run(['pane','zoom','--pane',pane,'--toggle']);
    }
    await owned.observeZoom(renamed);
    owned.verifyPinchZoom();
    // Without the tab the readback refuses; the zoomed pane is not enough.
    await expect(owned.verifyPanelActions(created,renamed,tab)).rejects.toThrow('Owned Herdr panel tab not observed');
    await owned.run(['tab','create','--no-focus','--workspace',id,'--label',tab,'--cwd',owned.ssh.directory]);
    await owned.verifyPanelActions(created,renamed,tab);
    // A rename that never happened leaves the created label in place.
    await expect(owned.verifyPanelActions(renamed,renamed,tab)).rejects.toThrow('Owned Herdr panel rename was not observed');
    await owned.expectNavigationBytes();
  } finally {await owned.stop();}
},30_000);

test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned Herdr fixture drives its live agent through Working and Needs attention on the real server without receiver bytes',async()=>{
  const owned=await HerdrFixture.start(herdrTools());
  try {
    const {agent}=owned.metadata();
    const rows=async()=>JSON.parse(await owned.run(['api','snapshot'])).result.snapshot.agents.map((row:Record<string,unknown>)=>[row.pane_id,row.agent_status]);
    expect(await rows()).toEqual([[agent.paneId,'unknown']]);
    for(const state of ['working','blocked','working'] as const) {
      await owned.reportAgentState(agent.paneId,state);
      expect(await rows()).toEqual([[agent.paneId,state]]);
    }
    await expect(owned.reportAgentState('w999:p999','blocked')).rejects.toThrow();
    expect(await rows()).toEqual([[agent.paneId,'working']]);
    await owned.expectBytes(Buffer.alloc(0));
  } finally {await owned.stop();}
},30_000);

test.skipIf(!process.env.LAZYSH_TEST_HERDR || !process.env.LAZYSH_TEST_AGENT_BIN || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned Herdr restore observation counts the real display client and admits only the typed bytes',async()=>{
  const owned=await HerdrFixture.start(herdrTools(),undefined,true);
  let client:OwnedProcess|undefined;
  const until=async(stage:string,ready:()=>Promise<boolean>|boolean)=>{
    const deadline=performance.now()+15_000;
    while(!await ready()){if(performance.now()>=deadline)throw new Error(`Owned Herdr restore probe stage unavailable: ${stage}`);await Bun.sleep(50);}
  };
  try {
    const token=`RESTORE_${owned.ssh.nonce}`;
    expect(await owned.observeRestore(token)).toEqual({clients:0,typed:false});
    client=await owned.ssh.client();
    await until('prompt',()=>client!.stdout.includes(owned.ssh.prompt));
    // The remote pty has no window size and Herdr refuses to attach to a zero-sized terminal.
    client.child.stdin!.write('stty rows 40 cols 100; exec herdr --session owned-guard\n');
    await until('attached',async()=>(await owned.observeRestore(token)).clients===1);
    expect(await owned.observeRestore(token)).toEqual({clients:1,typed:false});
    // Input sent before Herdr has painted its first display is not delivered to the pane.
    await until('painted',()=>client!.stdout.includes(owned.metadata().navigation!.source.marker));
    // A paste can arrive in pieces: a leading part of the typed bytes is progress, not a failure.
    client.child.stdin!.write(token);
    await until('first part',async()=>(await readFile(owned.bytes).catch(()=>Buffer.alloc(0))).length>0);
    expect((await owned.observeRestore(token)).typed).toBe(false);
    client.child.stdin!.write('\r');
    await until('typed',async()=>(await owned.observeRestore(token)).typed);
    expect(await owned.restoreBytesHold(token)).toBe(true);
    // A byte nobody typed through the app is a failure, not a count.
    client.child.stdin!.write('x');
    await until('stray byte',()=>owned.observeRestore(token).then(()=>false,error=>/Owned receiver bytes differ/.test(String(error))));
    expect(await owned.restoreBytesHold(token)).toBe(false);
    await client.stop();client=undefined;
    await until('detached',async()=>await owned.displayClients()===0);
  } finally {
    try{await client?.stop();}catch{/* Keep the original verdict. */}
    await owned.stop();
  }
  await expect(stat(owned.ssh.directory)).rejects.toMatchObject({code:'ENOENT'});
},60_000);

test.skipIf(process.platform!=='linux' || process.env.LAZYSH_TEST_SSH_USER_NAMESPACE!=='1' || !process.env.LAZYSH_TEST_RECEIVER_BIN)('owned namespaced SSH raw receiver root rejects the old namespace and admits exact delivery',async()=>{
  const source=process.env.LAZYSH_TEST_RECEIVER_BIN!;
  const image=await lstat(source),bytes=await readFile(source);
  expect(await realpath(source)===source).toBe(true);
  const sourceAdmitted=image.isFile() && image.uid===process.getuid?.() && (image.mode&0o100)!==0 && (image.mode&0o022)===0 && bytes.length<1024*1024;
  expect(sourceAdmitted).toBe(true);
  const hash=createHash('sha256').update(bytes).digest('hex');
  const groups=await readFile('/etc/group');
  for(const ownedReceiverRoot of [false,true]) {
    const fixture=await SshFixture.start(undefined,{privateTtyGroup:true,ownedReceiverRoot});
    let client:OwnedProcess|undefined,primary:unknown;
    try {
      const config=await readFile(join(fixture.directory,'sshd_config'),'utf8');
      expect(config).toContain(`timeout --kill-after=1s ${ownedReceiverRoot?600:90}s`);
      expect(config).not.toContain(`timeout --kill-after=1s ${ownedReceiverRoot?90:600}s`);
      const binary=join(fixture.directory,'receiver'),output=join(fixture.directory,'raw');
      await writeFile(binary,bytes,{mode:0o500,flag:'wx'});await mkdir(output,{mode:0o700});
      const copy=await lstat(binary);
      const copyAdmitted=copy.isFile() && copy.nlink===1 && copy.uid===process.getuid?.() && (copy.mode&0o777)===0o500;
      expect(copyAdmitted && createHash('sha256').update(await readFile(binary)).digest('hex')===hash).toBe(true);
      client=await fixture.client();
      const wait=async(stage:'prompt'|'metadata'|'rejection'|'ready'|'delivery'|'private',predicate:()=>boolean)=>{
        const deadline=performance.now()+5000;
        while(!predicate()) {
          if(client!.child.exitCode!==null || performance.now()>=deadline) {
            const primary=new Error('Owned receiver probe stage unavailable');
            const diagnostic=async(process:OwnedProcess)=>{try{return await process.startupDiagnostic();}catch{return {state:'observation-unavailable',exitCode:null};}};
            console.error(JSON.stringify({stage,lane:ownedReceiverRoot?'owned':'legacy',client:await diagnostic(client!),daemon:await diagnostic(fixture.daemon),
              clientErrors:receiverProbeErrors(client!.stderr),daemonErrors:receiverProbeErrors(fixture.daemon.stderr)}));
            throw primary;
          }
          await Bun.sleep(10);
        }
      };
      await wait('prompt',()=>client!.stdout.includes(fixture.prompt));
      const marker=`ROOT_${fixture.nonce}:`;
      client.child.stdin!.write(`printf 'ROOT_%s:%s:%s:%s:%s\n' '${fixture.nonce}' "$(id -u)" "$(stat -c %u /)" "$(stat -c %u /tmp)" "$(stat -c %u '${output}')"\n`);
      const metadata=()=>client!.stdout.match(new RegExp(marker+'([0-9]{1,10}):([0-9]{1,10}):([0-9]{1,10}):([0-9]{1,10})\\r?\n'));
      await wait('metadata',()=>metadata()!==null);
      const ids=metadata()!.slice(1).map(Number),admitted=(owner:number)=>owner===0 || owner===ids[0];
      expect(ids.every(Number.isSafeInteger)).toBe(true);
      expect(admitted(ids[1])).toBe(ownedReceiverRoot);
      expect(ids[3]===ids[0]).toBe(true);
      if(ownedReceiverRoot)expect(admitted(ids[2])).toBe(true);
      const ready=`IME_${fixture.nonce}_READY`,delivered=`IME_${fixture.nonce}_DELIVERED`;
      const exited=`EXIT_${fixture.nonce}:1`;
      client.child.stdin!.write(`'${binary}' '${output}' --ime-transactions '${fixture.nonce}'; printf 'EXIT_%s:%s\n' '${fixture.nonce}' "$?"\n`);
      if(!ownedReceiverRoot) {
        await wait('rejection',()=>client!.stdout.includes(exited));
        expect(client.stdout.includes('Owned terminal receiver failed') && !client.stdout.includes(ready)).toBe(true);
        for(const name of ['receiver-pid','received-bytes'])expect(await lstat(join(output,name)).then(()=>false,error=>{if(error.code==='ENOENT')return true;throw error;})).toBe(true);
      } else {
        await wait('ready',()=>client!.stdout.includes(ready));
        const text=await readFile(join(output,'receiver-pid'),'utf8');
        expect(/^[1-9][0-9]{0,9}\n$/.test(text)).toBe(true);
        const saved=await identity(Number(text.trim()));
        expect(saved!==undefined).toBe(true);
        let parent=saved,owned=false;
        for(let depth=0;parent && depth<16;depth++) {
          if(parent.pid===fixture.daemon.child.pid){owned=true;break;}
          parent=await identity(parent.parent);
        }
        expect(owned).toBe(true);
        expect(createHash('sha256').update(await readFile(`/proc/${saved!.pid}/exe`)).digest('hex')===hash).toBe(true);
        const wire=Buffer.from(`${IME_TRANSACTION_WIRE}\x1b[13;2u\r\x1b[13;2uowned-current-${fixture.nonce}`);
        client.child.stdin!.write(wire);
        await wait('delivery',()=>client!.stdout.includes(delivered));
        expect((await readFile(join(output,'received-bytes'))).equals(wire)).toBe(true);
        // The two soft line breaks and the text typed with Private keyboard on complete the wire, and only they are acknowledged.
        const typed=Buffer.concat([wire,Buffer.from(`\r\x1b[13;2uowned-private-${fixture.nonce}`)]),privateText=`IME_${fixture.nonce}_PRIVATE`;
        expect(client.stdout.includes(privateText)).toBe(false);
        client.child.stdin!.write(typed.subarray(wire.length));
        await wait('private',()=>client!.stdout.includes(privateText));
        // The Chat composer's committed CJK text and its Enter come last; the receiver acknowledges them only as the full wire.
        const staged=Buffer.concat([typed,Buffer.from(IME_CHAT_WIRE)]),chatText=`IME_${fixture.nonce}_CHAT`;
        expect(client.stdout.includes(chatText)).toBe(false);
        client.child.stdin!.write(staged.subarray(typed.length));
        await wait('chat',()=>client!.stdout.includes(chatText));
        expect((await identity(saved!.pid))?.start===saved!.start).toBe(true);
        const admitted=await checkRawReceiverIdentity(saved,undefined,fixture.daemon.child.pid!,hash);
        expect(admitted).toEqual(saved);
        await expect(checkRawReceiverIdentity(saved,undefined,fixture.daemon.child.pid!, '0'.repeat(64))).rejects.toThrow('image differs');
        await expect(checkRawReceiverIdentity(saved,{...saved!,start:'0'},fixture.daemon.child.pid!,hash)).rejects.toThrow('replaced');
        await expect(checkRawReceiverIdentity(saved,admitted,2147483647,hash)).rejects.toThrow('identity unavailable');
        await client.stop();
        const exitDeadline=performance.now()+5000;
        while(true) {
          const current=await identity(saved!.pid);
          if(!current || ['Z','X'].includes(current.state))break;
          if(performance.now()>=exitDeadline)throw new Error('Owned receiver did not exit after normal disconnect');
          await Bun.sleep(10);
        }
        // The monitor already read a live snapshot; ordinary disconnect can occur
        // before its next ancestry/executable/final identity observation.
        await expect(checkRawReceiverIdentity(saved,undefined,fixture.daemon.child.pid!,hash)).rejects.toThrow('not observed');
        expect(await checkRawReceiverIdentity(saved,admitted,fixture.daemon.child.pid!,hash)).toEqual(saved);
        expect(await checkRawReceiverIdentity(undefined,admitted,fixture.daemon.child.pid!,hash)).toEqual(saved);
        expect((await readFile(join(output,'received-bytes'))).equals(staged)).toBe(true);
      }
    } catch(error){primary=error;}
    finally {
      for(const cleanup of [()=>client?.stop(),()=>fixture.stop()])try{await cleanup();}catch(error){if(primary)console.error('Owned receiver probe cleanup failed after original failure');else primary=error;}
    }
    if(primary)throw primary;
    expect(await listening(fixture.port)).toBe(false);
    expect(await lstat(fixture.directory).then(()=>false,error=>{if(error.code==='ENOENT')return true;throw error;})).toBe(true);
  }
  expect((await readFile('/etc/group')).equals(groups)).toBe(true);
  const after=await lstat(source);
  expect(after.dev===image.dev && after.ino===image.ino && after.nlink===image.nlink && after.mode===image.mode && after.size===image.size && after.uid===image.uid).toBe(true);
  expect(createHash('sha256').update(await readFile(source)).digest('hex')===hash).toBe(true);
},15_000);

test('recorded companion source admission fails before constructing any SSH fixture',async()=>{
  for(const path of [undefined,'','relative','/owned/\nprivate'])await expect(recordedCompanionBytes(path)).rejects.toThrow('Explicit current-source');
});

test('recorded source byte admission allows Cargo hardlinks but rejects links, writable and oversized inputs without execution',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-recorded-source-'),path=join(directory,'source'),alias=join(directory,'cargo-alias');
  try {
    const bytes=Buffer.from('owned byte-admission fixture only; never executed');
    await writeFile(path,bytes,{mode:0o500});await link(path,alias);
    expect((await stat(path)).nlink).toBe(2);expect(await recordedCompanionBytes(alias)).toEqual(bytes);
    const symbolic=join(directory,'symbolic');await symlink(path,symbolic);await expect(recordedCompanionBytes(symbolic)).rejects.toThrow('Untrusted');
    await chmod(path,0o777);await expect(recordedCompanionBytes(path)).rejects.toThrow('Untrusted');
    await chmod(path,0o700);await truncate(path,256*1024*1024+1);await expect(recordedCompanionBytes(path)).rejects.toThrow('Untrusted');
  }finally{await rm(directory,{recursive:true,force:true});}
});
