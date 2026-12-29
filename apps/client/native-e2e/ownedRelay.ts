import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,rename,rm,writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {createServer as createHttpsServer,request as httpsRequest,type Server} from 'node:https';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {OwnedProcess} from '../../../tests/support/ownedProcess';
import {NativeGui,hostRootEntries} from './fixture';
import {hostRootArguments} from './policy';
import {workspaceAction} from './sshUi';
import {until} from './tools';

// What the real-window remote notification cases share: the owned relay, a verified-TLS front and the settings panel.

const ROOT=resolve(import.meta.dirname,'../../..');

export async function freePort() {
  const server=createServer();await new Promise<void>((yes,no)=>server.listen(0,'127.0.0.1',yes).once('error',no));
  const address=server.address();if(!address||typeof address==='string')throw new Error('Owned port unavailable');
  await new Promise<void>((yes,no)=>server.close(error=>error?no(error):yes()));return address.port;
}

export async function jsonRequest(origin:string,path:string,method:string,authorization:string|undefined,body:unknown,ca?:Buffer,extra:Record<string,string>={}) {
  const url=new URL(path,origin),data=body===undefined?undefined:JSON.stringify(body);
  return new Promise<any>((yes,no)=>{
    const request=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{method,ca,family:4,headers:{'Content-Type':'application/json',...extra,...(authorization?{Authorization:authorization}:{})}},response=>{
      let text='';response.setEncoding('utf8');response.on('data',chunk=>{text+=chunk;if(text.length>65536)request.destroy();});
      response.on('end',()=>{try{if(!response.statusCode||response.statusCode<200||response.statusCode>=300)throw new Error('status');yes(text?JSON.parse(text):null);}catch{no(new Error('Owned fixture response rejected'));}});
    });
    request.setTimeout(3000,()=>request.destroy());request.on('error',()=>no(new Error('Owned fixture request failed')));request.end(data);
  });
}

/** Starts the test-support relay in its own namespace; `configure` hands it the destination once its certificates exist. */
export async function startOwnedRelay(directory:string,children:OwnedProcess[]) {
  const nonce=randomUUID().replaceAll('-',''),admin=randomBytes(32).toString('hex');
  const relay=new OwnedProcess('/usr/bin/bwrap',['--unshare-user','--die-with-parent','--new-session',...hostRootArguments(await hostRootEntries()),
    '--proc','/proc','--dev','/dev','--dir','/tmp','--bind',directory,directory,
    '--ro-bind',join(ROOT,'target/debug/examples/owned_gotify_android'),'/relay','--chdir',directory,'--','/relay',directory],ROOT,
    {PATH:process.env.PATH,LAZYSH_ANDROID_GOTIFY:'1',LAZYSH_GOTIFY_FIXTURE_NONCE:nonce});children.push(relay);
  const phase=(name:string)=>relay.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(record=>record.nonce===nonce&&record.phase===name);
  await until('relay certificates',async()=>phase('certificates-ready'));
  const [ca,key,cert]=await Promise.all(['ca.pem','server-key.pem','server.pem'].map(name=>readFile(join(directory,name))));
  return {ca,key,cert,admin,async configure(destination:{origin:string;applicationToken?:string;webPush?:boolean}) {
    await writeFile(join(directory,'relay.pending'),JSON.stringify({schemaVersion:1,nonce,admin,...destination}),{mode:0o600,flag:'wx'});
    await rename(join(directory,'relay.pending'),join(directory,'relay.json'));
    const ready=await until('owned relay',async()=>phase('relay-ready'));
    return `http://127.0.0.1:${ready.port}`;
  }};
}

/** A verified-TLS front on a free port that counts what passed through it. */
export async function httpsFront(identity:{key:Buffer;cert:Buffer},upstream:string,servers:Server[],ca?:Buffer) {
  const seen={started:0,finished:0};
  const server=createHttpsServer({key:identity.key,cert:identity.cert},(incoming,response)=>{
    seen.started++;
    const url=new URL(incoming.url??'/',upstream);
    const forwarded=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{method:incoming.method,headers:incoming.headers,ca,family:4},reply=>{
      response.writeHead(reply.statusCode??502,reply.headers);reply.on('end',()=>seen.finished++);reply.pipe(response);
    });
    forwarded.on('error',()=>response.destroy());incoming.pipe(forwarded);
  });
  await new Promise<void>((yes,no)=>server.listen(0,'127.0.0.1',yes).once('error',no));
  servers.push(server);
  const address=server.address();if(!address||typeof address==='string')throw new Error('Owned front port unavailable');
  return {origin:`https://localhost:${address.port}`,seen};
}

/** Registers a source on the relay and enables delivery; `publish` sends one needs-attention event and waits for the relay to deliver it. */
export async function relaySource(relayOrigin:string,admin:string,alias:string) {
  const bearer=`Bearer ${admin}`,source=randomBytes(32).toString('hex');
  const account=await jsonRequest(relayOrigin,'/v1/admin/status','GET',bearer,undefined);
  await jsonRequest(relayOrigin,'/v1/admin/sources','POST',bearer,{accountId:account.accountId,id:randomUUID(),alias,tokenHash:[...createHash('sha256').update(source).digest()]});
  await jsonRequest(relayOrigin,'/v1/admin/destination/enable','POST',bearer,null);
  return {async publish() {
    const event=await jsonRequest(relayOrigin,'/v1/events','POST',`Bearer ${source}`,{eventId:randomUUID(),kind:'needs_attention'});
    await until('relay delivery',async()=>{const receipt=await jsonRequest(relayOrigin,`/v1/receipts/${event.receiptId}`,'GET',`Bearer ${source}`,undefined);return receipt.state==='accepted'?true:undefined;});
  }};
}

export async function openRemoteNotifications(gui:NativeGui) {
  const browser=gui.browser!;
  await workspaceAction(gui,'Preferences');
  const preferences=await browser.$('[role="dialog"][aria-label="Preferences"]');await preferences.waitForDisplayed();
  await (await preferences.$('button[data-settings-target="inbox"]')).click();
  const inbox=await preferences.$('[data-settings-page="inbox"]');await inbox.waitForDisplayed();
  // Already enabled after a relaunch.
  const enable=await inbox.$('button=Enable system notifications');
  if(await enable.isExisting())await enable.click();
  await (await inbox.$('button=Pause system notifications')).waitForDisplayed();
  await (await preferences.$('button[data-settings-target="notifications"]')).click();
  const panel=await browser.$('.remote-notifications');await panel.waitForDisplayed();
  return {preferences,panel};
}

/** The desktop notifications the owned server on the private bus has received. */
export const shown=(notifications:OwnedProcess)=>notifications.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(item=>item.event==='notify');

export async function stopOwnedRemote(gui:NativeGui|undefined,servers:Server[],children:OwnedProcess[],directory:string) {
  const errors:unknown[]=[];
  try {await gui?.stop();} catch(error) {errors.push(error);}
  for(const server of servers)try {await new Promise<void>((yes,no)=>{server.close(error=>error?no(error):yes());server.closeAllConnections();});} catch(error) {errors.push(error);}
  for(const child of children.reverse())try {await child.stop();} catch(error) {errors.push(error);}
  try {await rm(directory,{recursive:true,force:true});} catch(error) {errors.push(error);}
  if(errors.length)throw new AggregateError(errors,'Owned remote notification cleanup failed');
}
