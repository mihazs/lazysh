import {expect,test} from 'bun:test';
import {OUTPUT_LIMIT,OwnedProcess} from './support/ownedProcess';
import {readdir,readlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {ZellijFixture,zellijActiveTab,zellijActiveTabSettled,zellijClientCount,zellijClientCountSettled,zellijDetachedMarker,zellijFailureClientReceipt,zellijScreenSettled,zellijTabHistoryVerified} from './support/androidZellij';
import {listening} from './support/androidSsh';
import {zellijClients} from '../apps/client/native-e2e/zellijPane';

test('Zellij host readback admits only the two owned tabs and reports the single active one',()=>{
  const tab=(position:number,name:string,active:boolean)=>({position,name,active,tab_id:position});
  const read=(tabs:unknown[])=>zellijActiveTab(JSON.stringify(tabs));
  expect(read([tab(0,'alpha',false),tab(1,'beta',false)])).toBeNull();
  expect(read([tab(0,'alpha',true),tab(1,'beta',false)])).toBe(0);
  expect(read([tab(0,'alpha',false),tab(1,'beta',true)])).toBe(1);
  for(const invalid of [[],[tab(0,'alpha',true)],[tab(0,'alpha',true),tab(1,'gamma',false)],[tab(1,'beta',true),tab(0,'alpha',false)],
    [tab(0,'alpha',true),tab(1,'beta',true)],[tab(0,'alpha',true),tab(1,'beta',false),tab(2,'alpha',false)],[tab(0,'alpha',1 as unknown as boolean),tab(1,'beta',false)],[null,null]])
    expect(()=>read(invalid)).toThrow('Owned Zellij topology changed');
  expect(()=>read([])).toThrow('expected two tabs');
  expect(()=>read([tab(1,'alpha',true),tab(0,'beta',false)])).toThrow('unexpected tab positions');
  expect(()=>read([tab(0,'private-tab-name',true),tab(1,'beta',false)])).toThrow(/^Owned Zellij topology changed \(unexpected tab names\)$/);
  expect(()=>read([{...tab(0,'alpha',true),active:1},tab(1,'beta',false)])).toThrow('invalid active flags');
  expect(()=>read([tab(0,'alpha',true),tab(1,'beta',true)])).toThrow('multiple active tabs');
  for(const text of ['','not json','{"position":0}',JSON.stringify([tab(0,'alpha',true),tab(1,'beta',false)]).padEnd(16385,' ')])
    expect(()=>zellijActiveTab(text)).toThrow('Owned Zellij topology changed');
});

test('Zellij readback survives one unreadable answer but not a topology that stays wrong',async()=>{
  const owned=JSON.stringify([{position:0,name:'alpha',active:true},{position:1,name:'beta',active:false}]);
  const answers=(...texts:string[])=>{let reads=0;return {read:async()=>texts[Math.min(reads++,texts.length-1)],reads:()=>reads};};
  const transient=answers('',owned);
  expect(await zellijActiveTabSettled(transient.read)).toBe(0);
  expect(transient.reads()).toBe(2);
  const changed=answers('[]');
  await expect(zellijActiveTabSettled(changed.read,3)).rejects.toThrow('Owned Zellij topology changed');
  expect(changed.reads()).toBe(3);
});

test('Zellij readback retries a failing command and a command that keeps failing surfaces its own error',async()=>{
  const owned=JSON.stringify([{position:0,name:'alpha',active:true},{position:1,name:'beta',active:false}]);
  let reads=0;
  expect(await zellijActiveTabSettled(async()=>{if(++reads<3)throw new Error('Owned fixture failed: owned Zellij observation; exit=1');return owned;})).toBe(0);
  expect(reads).toBe(3);
  reads=0;
  await expect(zellijActiveTabSettled(async()=>{reads++;throw new Error('Owned fixture failed: owned Zellij observation; exit=1');},4)).rejects.toThrow('exit=1');
  expect(reads).toBe(4);
});

test('Zellij attach history requires attach, Tab 2, detach, reattach on that tab, Tab 1, Jump To tab 2 and the final detach in order',()=>{
  expect(zellijTabHistoryVerified([null,0,1,null,1,0,1,null])).toBe(true);
  for(const history of [[],[null,0,1,null],[null,0,1,null,1,0],[null,0,1,null,1,0,null],[null,0,null,0,null],[null,0,1,null,0,1,null],[0,1,null,1,0,1,null],[null,0,1,null,1,0,1,null,0]])
    expect(zellijTabHistoryVerified(history)).toBe(false);
  // The WebView case also pulls the header and swipes two fingers, each to the next tab.
  expect(zellijTabHistoryVerified([null,0,1,null,1,0,1,0,1,null],true)).toBe(true);
  for(const history of [[null,0,1,null,1,0,1,null],[null,0,1,null,1,0,1,0,null]] as const)
    expect(zellijTabHistoryVerified(history,true)).toBe(false);
});

test('Zellij client count is the rows under the header and refuses anything else',()=>{
  const header='CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n';
  expect(zellijClientCount(header)).toBe(0);
  expect(zellijClientCount(`${header}1 terminal_1 sleep 3600\n`)).toBe(1);
  for(const malformed of ['', 'No such session\n', 'CLIENT_ID ZELLIJ_PANE_ID UNKNOWN\n',
    `${header}4294967296 terminal_1 sleep\n`, `${header}1 terminal_4294967296 sleep\n`])
    expect(()=>zellijClientCount(malformed)).toThrow('unreadable');
});

test('Zellij detach evidence does not replace a failed viewport verdict with a scrollback hit',async()=>{
  const marker='OWNED_MARKER',calls:string[][]=[],reports:unknown[]=[];
  const panes=JSON.stringify([{id:0,is_plugin:false,tab_position:0,tab_name:'alpha'},{id:1,is_plugin:false,tab_position:1,tab_name:'beta'}]);
  const read=async(args:string[])=>{
    calls.push(args);
    return args[0]==='list-panes'?panes:args.includes('--full')?`older ${marker}`:'current content';
  };
  expect(await zellijDetachedMarker(read,marker,receipt=>reports.push(receipt))).toBe(false);
  expect(calls).toEqual([
    ['dump-screen','--pane-id','terminal_1'],['dump-screen','--pane-id','terminal_1','--full'],['list-panes','--tab','--json'],
  ]);
  expect(reports).toEqual([{viewport:'missing',scrollback:'present',mapping:'expected'}]);
  calls.length=0;reports.length=0;
  expect(await zellijDetachedMarker(async args=>{calls.push(args);return marker;},marker,receipt=>reports.push(receipt))).toBe(true);
  expect(calls).toHaveLength(1);
  expect(reports).toEqual([]);
});

test('Zellij restore asks again for a dropped dump-screen reply and judges any readable screen at once',async()=>{
  const marker='OWNED_MARKER',reports:unknown[]=[];
  const report=(receipt:unknown)=>reports.push(receipt);
  let reads=0;
  expect(await zellijDetachedMarker(async()=>++reads===1?'':marker,marker,report)).toBe(true);
  expect(reads).toBe(2);
  expect(reports).toEqual([]);
  // A blank pane still prints its newline: it is read once, never retried into a pass.
  reads=0;
  expect(await zellijDetachedMarker(async args=>{
    if(args[0]==='list-panes')return '[]';
    if(args.includes('--full'))return marker;
    return ++reads===1?'\n':marker;
  },marker,report)).toBe(false);
  expect(reads).toBe(1);
  reads=0;
  expect(await zellijScreenSettled(async()=>{reads++;return '';})).toBe('');
  expect(reads).toBe(10);
});

test('Zellij detach evidence distinguishes an empty, capped or failed capture',async()=>{
  const reports:unknown[]=[];
  const report=(receipt:unknown)=>reports.push(receipt);
  expect(await zellijDetachedMarker(async args=>args[0]==='list-panes'?'[]':args.includes('--full')?' '.repeat(OUTPUT_LIMIT):'', 'OWNED_MARKER',report)).toBe(false);
  expect(reports).toEqual([{viewport:'empty',scrollback:'bounded',mapping:'changed'}]);
  reports.length=0;
  const failure=new Error('original dump failure');
  const failedRead=async(args:string[])=>{
    if(args[0]==='dump-screen'&&!args.includes('--full'))throw failure;
    if(args[0]==='list-panes')return 'truncated [';
    throw new Error('supplemental dump failure');
  };
  await expect(zellijDetachedMarker(failedRead,'OWNED_MARKER',report)).rejects.toBe(failure);
  expect(reports).toEqual([{viewport:'unavailable',scrollback:'unavailable',mapping:'unavailable'}]);
  await expect(zellijDetachedMarker(failedRead,'OWNED_MARKER',()=>{throw new Error('reporter failed');})).rejects.toBe(failure);
});

for(const [owner,observe] of [
  ['Android',zellijClientCountSettled],
  ['native GUI',(read:()=>Promise<string>)=>zellijClients({zellij:read},'owned')],
] as const)test(`${owner} Zellij restore retries an unreadable client count without treating it as zero`,async()=>{
  const header='CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n',one=header+'1 terminal_1 sleep 3600\n';
  let reads=0;
  expect(await observe(async()=>++reads===1?'':one)).toBe(1);
  expect(reads).toBe(2);
  for(const [count,text] of [[0,header],[1,one],[2,one+'2 terminal_2 bash\n']] as const){
    reads=0;
    expect(await observe(async()=>{reads++;return text;})).toBe(count);
    expect(reads).toBe(1);
  }
  reads=0;
  await expect(observe(async()=>{reads++;return '';})).rejects.toThrow('Owned Zellij client list unreadable (0 bytes)');
  expect(reads).toBe(10);
});

test('Zellij failure evidence separates a visible zero-client server from no-session and unreadable routes',async()=>{
  const read=(script:string)=>zellijFailureClientReceipt(()=>new OwnedProcess('/bin/sh',['-c',script]));
  expect(await read("printf 'CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n'")).toEqual({state:'count',clients:0});
  expect(await read("printf 'CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n1 terminal_1 owned-private-command\n'")).toEqual({state:'count',clients:1});
  expect(await read("printf 'There is no active session!\n' >&2; exit 1")).toEqual({state:'no-session'});
  expect(await read("printf 'owned private session text'")).toEqual({state:'unreadable'});
  expect(await read("printf 'owned private failure' >&2; exit 255")).toEqual({state:'unavailable'});
});

test('Zellij failure evidence refuses a multiline pane command as a client count',async()=>{
  const header='CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n';
  const terminal='1         terminal_1     /bin/sh -c while :; do read -r ignored; done';
  const multiline=terminal+'\n# owned simulated continuation';
  const read=(rows:string)=>zellijFailureClientReceipt(()=>new OwnedProcess('/bin/sh',['-c','printf %s "$1"','owned',header+rows]));
  expect(await read(terminal)).toEqual({state:'count',clients:1});
  expect(await read(terminal+'\n2         plugin_3       owned plugin')).toEqual({state:'count',clients:2});
  expect(await read(multiline)).toEqual({state:'unreadable'});
  expect(await read(multiline+'\n2         terminal_2     /bin/sh')).toEqual({state:'unreadable'});
});

// Real pinned tools are explicit; ordinary host checks never download or guess a binary.
test.skipIf(process.platform!=='linux' || !process.env.LAZYSH_TEST_ZELLIJ)('owned Zellij session follows a real attach, tab switches and detaches and is gone with its fixture',async()=>{
  const owned=await ZellijFixture.start();
  const {directory,port}=owned.ssh;
  let client:Awaited<ReturnType<typeof owned.ssh.client>>|undefined;
  try {
    const environment=await owned.ssh.client(true,'printenv TMPDIR');
    expect((await environment.finish('owned Zellij runtime directory',5000)).trim()).toBe(join(directory,'tmp'));
    expect(owned.metadata().tabs.map(({position,name})=>[position,name])).toEqual([[0,'alpha'],[1,'beta']]);
    await expect(owned.verifyDetachedAndReattached()).rejects.toThrow('Owned Zellij attach, numbered tabs and detach were not observed');
    const wait=async(predicate:()=>boolean|Promise<boolean>)=>{
      const deadline=performance.now()+10_000;
      while(!await predicate()){expect(performance.now()).toBeLessThan(deadline);await Bun.sleep(25);}
    };
    const active=async(position:0|1|null)=>wait(async()=>{await owned.observe();return owned.diagnostic().history.at(-1)===position;});
    const attach=async(marker:string)=>{
      const shell=await owned.ssh.client();
      await wait(()=>shell.stdout.includes(owned.ssh.prompt));
      shell.child.stdin!.write(`exec zellij attach '${owned.name}'\n`);
      await wait(()=>shell.stdout.includes(marker));
      return shell;
    };
    const [alpha,beta]=owned.metadata().tabs;
    const goTo=(number:number)=>owned.ssh.zellij(['--session',owned.name,'action','go-to-tab',String(number)]);
    await active(null);
    expect(await owned.observeRestore()).toEqual({clients:0});
    const bothRoutes=(clients:number)=>({
      schemaVersion:1,scope:'post-instrumentation-failure',fixture:{state:'count',clients},ssh:{state:'count',clients},
    });
    expect(await owned.failureClientRoutes()).toEqual(bothRoutes(0));
    const otherSocket=()=>owned.ssh.client(true,`ZELLIJ_SOCKET_DIR='${directory}/unused-socket' zellij --session '${owned.name}' action list-clients`);
    expect(await zellijFailureClientReceipt(otherSocket)).toEqual({state:'no-session'});
    client=await attach(alpha.marker);await active(0);
    expect(await owned.observeRestore()).toEqual({clients:1});
    expect(await owned.failureClientRoutes()).toEqual(bothRoutes(1));
    expect(await owned.initialRestoreDiagnostic()).toEqual({active:0,alphaPresent:true});
    expect(client.stdout.includes(beta.marker)).toBe(false);
    await goTo(2);await active(1);
    expect(await owned.initialRestoreDiagnostic()).toEqual({active:1,alphaPresent:true});
    await wait(()=>client!.stdout.includes(beta.marker));
    await client.stop();await active(null);
    client=await attach(beta.marker);await active(1);
    await goTo(1);await active(0);
    // Jump To applies the tab id of the second tab.
    await goTo(2);await active(1);
    expect(await owned.paneHolds(beta.marker)).toBe(true);
    // The phone's pinch: a split, then the focused pane zoomed and restored, as `zellij_action` sends them.
    expect(()=>owned.verifyPinchZoom()).toThrow('Owned Zellij pinch zoom and unzoom were not observed');
    const action=(...args:string[])=>owned.ssh.zellij(['--session',owned.name,'action',...args]);
    await action('new-pane','--direction','down');
    // The phone's two-finger swipes up and down, as `zellij_action` sends them: the other pane and back.
    await owned.observe();
    for(const swipe of ['focus-next-pane','focus-previous-pane']) {
      expect(()=>owned.verifyPaneSwipes()).toThrow('Owned Zellij two-finger pane swipes were not observed');
      await action(swipe);await Bun.sleep(300);await owned.observe();
    }
    owned.verifyPaneSwipes();
    for(let pinch=0;pinch<2;pinch++){await action('toggle-fullscreen');await Bun.sleep(300);await owned.observe();}
    owned.verifyPinchZoom();
    // Back to the tab's one pane, which the steps below type into and read.
    await action('close-pane');
    // The restore cases type into the focused pane of this tab and read its echo back from the host.
    await owned.ssh.zellij(['--session',owned.name,'action','write-chars','RESTORE_echo']);
    await wait(()=>owned.paneHolds('RESTORE_echo'));
    expect(await owned.paneHolds(alpha.marker)).toBe(false);
    await client.stop();
    // The final detach leaves the remembered session, both tabs and the single start of each pane.
    await owned.verifyDetachedAndReattached();
    expect(owned.diagnostic()).toEqual({schemaVersion:1,history:[null,0,1,null,1,0,1,null],tabs:2});
    expect(await owned.failureDiagnostic()).toMatchObject({schemaVersion:2,log:{state:'available',truncated:false,serverStarts:1,clientStarts:2}});
    const reports:unknown[]=[];
    expect(await owned.detachedPaneHolds('RESTORE_echo',receipt=>reports.push(receipt))).toBe(true);
    expect(reports).toEqual([]);
    expect(await owned.detachedPaneHolds('NOT_IN_THE_OWNED_RESTORE_PANE',receipt=>reports.push(receipt))).toBe(false);
    expect(reports).toEqual([{viewport:'missing',scrollback:'missing',mapping:'expected'}]);
  } finally {
    await client?.stop();
    await owned.stop();
    await owned.stop();
  }
  expect(await listening(port)).toBe(false);
  await expect(stat(directory)).rejects.toMatchObject({code:'ENOENT'});
  // No process of the private Zellij copy outlives the fixture, whether it ran in sshd's namespace or not.
  const survivors=[];
  for(const entry of await readdir('/proc'))if(/^[1-9][0-9]*$/.test(entry) && (await readlink(`/proc/${entry}/exe`).catch(()=>'')).startsWith(`${directory}/bin/zellij`))survivors.push(entry);
  expect(survivors).toEqual([]);
},90_000);
