import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {chmod,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createServer as createHttpsServer,request as httpsRequest} from 'node:https';
import {request as httpRequest} from 'node:http';
import {join,resolve} from 'node:path';
import {expect,it} from 'vitest';
import {OwnedProcess} from '../../../tests/support/ownedProcess';
import {gotifyOfficialArtifact,gotifyServerEnvironment} from '../../../tests/support/gotifyServer';
import {NativeGui,hostRootEntries} from './fixture';
import {hostRootArguments} from './policy';
import {until} from './tools';
import {workspaceAction} from './sshUi';

const ROOT=resolve(import.meta.dirname,'../../..');
async function port() {
  const server=createServer();await new Promise<void>((yes,no)=>server.listen(0,'127.0.0.1',yes).once('error',no));
  const address=server.address();if(!address||typeof address==='string')throw new Error('Owned Gotify port unavailable');
  await new Promise<void>((yes,no)=>server.close(error=>error?no(error):yes()));return address.port;
}

async function gotifyJsonRequest(origin:string,path:string,method:string,authorization:string|undefined,body:unknown,ca?:Buffer,extra:Record<string,string>={}) {
  const url=new URL(path,origin),data=body===undefined?undefined:JSON.stringify(body);
  return new Promise<any>((yes,no)=>{
    const request=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{method,ca,family:4,headers:{'Content-Type':'application/json',...extra,...(authorization?{Authorization:authorization}:{})}},response=>{
      let text='';response.setEncoding('utf8');response.on('data',chunk=>{text+=chunk;if(text.length>65536)request.destroy();});
      response.on('end',()=>{try{if(!response.statusCode||response.statusCode<200||response.statusCode>=300)throw new Error('status');yes(text?JSON.parse(text):null);}catch{no(new Error('Owned Gotify response rejected'));}});
    });
    request.setTimeout(3000,()=>request.destroy());request.on('error',()=>no(new Error('Owned Gotify request failed')));request.end(data);
  });
}

it.skipIf(process.env.LAZYSH_DESKTOP_GOTIFY!=='1')('delivers a real relay event through Gotify to desktop notifications, then pauses, resumes and removes its credential',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-desktop-gotify-');await chmod(directory,0o700);
  const children:OwnedProcess[]=[];let gui:NativeGui|undefined;let proxy:ReturnType<typeof createHttpsServer>|undefined;
  try {
    const pins=JSON.parse(await readFile(join(ROOT,'apps/client/src-tauri/fixtures/gotify-provenance.json'),'utf8'));
    const archive=await readFile(process.env.LAZYSH_GOTIFY_SERVER_ZIP!);gotifyOfficialArtifact(archive,pins.server);
    const zip=join(directory,'gotify.zip');await writeFile(zip,archive,{mode:0o600});
    await new OwnedProcess('/usr/bin/unzip',['-j',zip,pins.server.member,'-d',directory],directory).finish('owned Gotify extraction',10_000);
    const binary=join(directory,pins.server.member),bytes=await readFile(binary);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(pins.server.executableSha256);await chmod(binary,0o500);
    const nonce=randomUUID().replaceAll('-','');
    const relay=new OwnedProcess('/usr/bin/bwrap',['--unshare-user','--die-with-parent','--new-session',...hostRootArguments(await hostRootEntries()),
      '--proc','/proc','--dev','/dev','--dir','/tmp','--bind',directory,directory,
      '--ro-bind',join(ROOT,'target/debug/examples/owned_gotify_android'),'/relay','--chdir',directory,'--','/relay',directory],ROOT,
      {PATH:process.env.PATH,LAZYSH_ANDROID_GOTIFY:'1',LAZYSH_GOTIFY_FIXTURE_NONCE:nonce});children.push(relay);
    const phase=(name:string)=>relay.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(record=>record.nonce===nonce&&record.phase===name);
    await until('Gotify certificates',async()=>phase('certificates-ready'));
    const ca=await readFile(join(directory,'ca.pem')),httpsPort=await port();let httpPort=await port();while(httpPort===httpsPort)httpPort=await port();
    const origin=`https://localhost:${httpsPort}`,password=randomUUID(),admin=randomBytes(32).toString('hex'),source=randomBytes(32).toString('hex');
    const server=new OwnedProcess(binary,[],directory,gotifyServerEnvironment(directory,httpsPort,httpPort,password));children.push(server);
    await until('Gotify health',async()=>{try{return await gotifyJsonRequest(origin,'/health','GET',undefined,undefined,ca);}catch{return undefined;}});
    const basic=`Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;
    const application=await gotifyJsonRequest(origin,'/application','POST',basic,{name:'owned-relay'},ca);
    const reader=await gotifyJsonRequest(origin,'/client','POST',basic,{name:'owned-desktop'},ca);
    await writeFile(join(directory,'relay.pending'),JSON.stringify({schemaVersion:1,nonce,origin,applicationToken:application.token,admin}),{mode:0o600,flag:'wx'});
    await rename(join(directory,'relay.pending'),join(directory,'relay.json'));
    const ready=await until('Gotify relay',async()=>phase('relay-ready'));
    const relayOrigin=`http://127.0.0.1:${ready.port}`,bearer=`Bearer ${admin}`,alias='private-owned-host';
    const account=await gotifyJsonRequest(relayOrigin,'/v1/admin/status','GET',bearer,undefined);
    await gotifyJsonRequest(relayOrigin,'/v1/admin/sources','POST',bearer,{accountId:account.accountId,id:randomUUID(),alias,tokenHash:[...createHash('sha256').update(source).digest()]});
    await gotifyJsonRequest(relayOrigin,'/v1/admin/destination/enable','POST',bearer,null);
    let requests=0,startedRequests=0;
    proxy=createHttpsServer({key:await readFile(join(directory,'server-key.pem')),cert:await readFile(join(directory,'server.pem'))},(incoming,response)=>{
      startedRequests++;
      const upstream=httpsRequest(new URL(incoming.url??'/',origin),{method:incoming.method,headers:incoming.headers,ca,family:4},reply=>{
        response.writeHead(reply.statusCode??502,reply.headers);reply.on('end',()=>requests++);reply.pipe(response);
      });
      upstream.on('error',()=>response.destroy());incoming.pipe(upstream);
    });
    await new Promise<void>((yes,no)=>proxy!.listen(0,'127.0.0.1',yes).once('error',no));
    const address=proxy.address();if(!address||typeof address==='string')throw new Error('Owned Gotify proxy port unavailable');
    const clientOrigin=`https://localhost:${address.port}`;
    gui=await NativeGui.startWithGotifyRoot(ca);await gui.assertDisposableCredential('empty');
    const notifications=await gui.notificationServer(),browser=gui.browser!;
    await workspaceAction(gui,'Preferences');
    const preferences=await browser.$('[role="dialog"][aria-label="Preferences"]');await preferences.waitForDisplayed();
    await (await preferences.$('button[data-settings-target="inbox"]')).click();
    const inbox=await preferences.$('[data-settings-page="inbox"]');await inbox.waitForDisplayed();
    await (await inbox.$('button=Enable system notifications')).click();
    await (await inbox.$('button=Pause system notifications')).waitForDisplayed();
    await (await preferences.$('button[data-settings-target="notifications"]')).click();
    const panel=await browser.$('.remote-notifications');await panel.waitForDisplayed();
    await (await panel.$('input[type="url"]')).setValue(clientOrigin);
    await (await panel.$('input[type="password"]')).setValue(reader.token);
    await (await panel.$('button=Connect')).click();
    await (await panel.$('button=Pause')).waitForDisplayed({timeout:20_000});await gui.assertDisposableCredential('saved');
    const records=()=>notifications.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(item=>item.event==='notify');
    const publish=async()=>{
      const eventId=randomUUID(),event=await gotifyJsonRequest(relayOrigin,'/v1/events','POST',`Bearer ${source}`,{eventId,kind:'needs_attention'});
      await until('relay delivery',async()=>{const receipt=await gotifyJsonRequest(relayOrigin,`/v1/receipts/${event.receiptId}`,'GET',`Bearer ${source}`,undefined);return receipt.state==='accepted'?true:undefined;});
    };
    await gotifyJsonRequest(origin,'/message','POST',undefined,{title:'lazysh',message:`${'a'.repeat(65)}: needs_attention`,priority:5},ca,{'X-Gotify-Key':application.token});
    const beforeOversized=startedRequests;
    await browser.waitUntil(async()=>requests>beforeOversized,{timeout:20_000});await new Promise(yes=>setTimeout(yes,250));expect(records()).toHaveLength(0);
    await publish();await browser.waitUntil(async()=>records().length===1,{timeout:20_000});
    expect(records()[0]).toMatchObject({summary:'lazysh · Needs you',body:'An agent needs your attention.'});
    expect(JSON.stringify(records()[0])).not.toContain(alias);
    expect(records()[0].actions).toEqual(expect.arrayContaining(['open-session','Open session']));
    notifications.child.stdin!.write(`invoke ${records()[0].id} open-session\n`);
    await browser.waitUntil(async()=>notifications.stdout.includes('"event":"invoked"'),{timeout:10_000});
    expect(await preferences.isDisplayed()).toBe(true);
    await (await panel.$('button=Pause')).click();await (await panel.$('button=Resume')).waitForDisplayed();
    await new Promise(yes=>setTimeout(yes,250));const pausedRequests=requests;await publish();await new Promise(yes=>setTimeout(yes,17_000));expect(requests).toBe(pausedRequests);expect(records()).toHaveLength(1);
    await (await panel.$('button=Resume')).click();await (await panel.$('button=Pause')).waitForDisplayed();
    await publish();await browser.waitUntil(async()=>records().length===2,{timeout:20_000});
    await (await panel.$('button=Remove from this computer')).click();await (await panel.$('button=Connect')).waitForDisplayed();
    await gui.assertDisposableCredential('empty');
  } finally {
    const errors:unknown[]=[];
    try {await gui?.stop();} catch(error) {errors.push(error);}
    try {if(proxy)await new Promise<void>((yes,no)=>proxy!.close(error=>error?no(error):yes()));} catch(error) {errors.push(error);}
    for(const child of children.reverse())try {await child.stop();} catch(error) {errors.push(error);}
    try {await rm(directory,{recursive:true,force:true});} catch(error) {errors.push(error);}
    if(errors.length)throw new AggregateError(errors,'Owned Gotify cleanup failed');
  }
},180_000);
