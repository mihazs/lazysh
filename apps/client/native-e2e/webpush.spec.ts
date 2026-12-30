import {createHash,randomBytes} from 'node:crypto';
import {chmod,mkdtemp,readFile} from 'node:fs/promises';
import type {Server} from 'node:https';
import {expect,it} from 'vitest';
import {OwnedProcess} from '../../../tests/support/ownedProcess';
import {NativeGui} from './fixture';
import {freePort,httpsFront,jsonRequest,openRemoteNotifications,relaySource,shown,startOwnedRelay,stopOwnedRemote} from './ownedRelay';
import {until} from './tools';

// The desktop as the relay's second device, enrolled from the settings screen on the real window (#5239): an owned
// relay, the pinned official ntfy 2.38.0 server and the disposable Secret Service. It needs a `gotify-tls-acceptance` build.

const NTFY_SHA256='1be73362c81b8863fd508d7881fde03c81a73fb61bf527a406c1375d495bd178';

it.skipIf(!process.env.LAZYSH_NTFY_SERVER)('enrolls the encrypted receiver into the credential store, keeps it across a restart and frees the relay slot on removal',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-desktop-webpush-');await chmod(directory,0o700);
  const children:OwnedProcess[]=[],servers:Server[]=[];let gui:NativeGui|undefined;
  try {
    const binary=process.env.LAZYSH_NTFY_SERVER!;
    expect(createHash('sha256').update(await readFile(binary)).digest('hex')).toBe(NTFY_SHA256);
    const relay=await startOwnedRelay(directory,children),ntfyPort=await freePort(),local=`http://127.0.0.1:${ntfyPort}`;
    // ntfy listens in plain HTTP behind the front, whose requests show when the desktop has read the topic.
    const front=await httpsFront(relay,local,servers);
    const ntfy=new OwnedProcess(binary,['serve'],directory,{HOME:directory,NTFY_BASE_URL:front.origin,
      NTFY_LISTEN_HTTP:`127.0.0.1:${ntfyPort}`,NTFY_CACHE_FILE:`${directory}/cache.db`});children.push(ntfy);
    await until('ntfy health',async()=>{try{return await jsonRequest(local,'/v1/health','GET',undefined,undefined);}catch{return undefined;}});
    const relayOrigin=await relay.configure({origin:front.origin,webPush:true});
    const relayFront=await httpsFront(relay,relayOrigin,servers);
    // The add-device slot is single: the relay refuses another capability (409) until the device in it is revoked.
    const addDevice=async(capability=randomBytes(32).toString('hex'))=>(await fetch(`${relayOrigin}/v1/admin/push/add-device`,{method:'POST',
      headers:{Authorization:`Bearer ${relay.admin}`,'Content-Type':'application/json'},body:JSON.stringify({capability})})).status;
    const capability=randomBytes(32).toString('hex');
    expect(await addDevice(capability)).toBe(200);

    gui=await NativeGui.startWithGotifyRoot(relay.ca);await gui.assertDisposableCredential('empty');
    const notifications=await gui.notificationServer();
    let {panel}=await openRemoteNotifications(gui);
    await (await panel.$('select')).selectByAttribute('value','webpush');
    const field=(label:string)=>panel.$(`label*=${label}`).$('input');
    await (await field('ntfy server address')).setValue(front.origin);
    await (await field('ntfy topic')).setValue('desk');
    await (await field('Relay address')).setValue(relayFront.origin);
    await (await field('Add-device capability')).setValue(capability);
    await (await panel.$('button=Connect')).click();
    await (await panel.$('button=Pause')).waitForDisplayed({timeout:45_000});await gui.assertDisposableCredential('saved');
    expect(await addDevice()).toBe(409);
    const {publish}=await relaySource(relayOrigin,relay.admin,'private-owned-host');

    const read=front.seen.finished;
    await gui.killAndRelaunch();
    // The relaunched receiver's first reading is its baseline; only what arrives after it is shown.
    await until('relaunched receiver baseline',async()=>front.seen.finished>read?true:undefined);
    await gui.assertDisposableCredential('unchanged');
    ({panel}=await openRemoteNotifications(gui));
    expect(await (await panel.$('[role="status"]')).getText()).toBe(`Receiving from ${front.origin}.`);
    expect(shown(notifications)).toHaveLength(0);
    await publish();await until('encrypted event notification',async()=>shown(notifications).length===1?true:undefined);
    expect(shown(notifications)[0]).toMatchObject({summary:'lazysh · Needs you',body:'An agent needs your attention.'});
    expect(await addDevice()).toBe(409);

    // Centred first: with its middle on the dialog's clip edge, WebKit does not scroll and the click finds only the dialog.
    const remove=await panel.$('button=Remove from this computer');await remove.scrollIntoView({block:'center'});
    await remove.click();await (await panel.$('button=Connect')).waitForDisplayed({timeout:20_000});
    await gui.assertDisposableCredential('empty');
    expect(await (await panel.$('[role="alert"]')).isExisting()).toBe(false);
    expect(await addDevice()).toBe(200);
  } finally {
    await stopOwnedRemote(gui,servers,children,directory);
  }
},180_000);
