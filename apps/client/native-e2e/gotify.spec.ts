import {createHash,randomUUID} from 'node:crypto';
import {chmod,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import type {Server} from 'node:https';
import {join,resolve} from 'node:path';
import {expect,it} from 'vitest';
import {OwnedProcess} from '../../../tests/support/ownedProcess';
import {gotifyOfficialArtifact,gotifyServerEnvironment} from '../../../tests/support/gotifyServer';
import {NativeGui} from './fixture';
import {freePort,httpsFront,jsonRequest,openRemoteNotifications,relaySource,shown,startOwnedRelay,stopOwnedRemote} from './ownedRelay';
import {until} from './tools';

const ROOT=resolve(import.meta.dirname,'../../..');

it.skipIf(process.env.LAZYSH_DESKTOP_GOTIFY!=='1')('delivers a real relay event through Gotify to desktop notifications, then pauses, resumes and removes its credential',async()=>{
  const directory=await mkdtemp('/tmp/lazysh-desktop-gotify-');await chmod(directory,0o700);
  const children:OwnedProcess[]=[],servers:Server[]=[];let gui:NativeGui|undefined;
  try {
    const pins=JSON.parse(await readFile(join(ROOT,'apps/client/src-tauri/fixtures/gotify-provenance.json'),'utf8'));
    const archive=await readFile(process.env.LAZYSH_GOTIFY_SERVER_ZIP!);gotifyOfficialArtifact(archive,pins.server);
    const zip=join(directory,'gotify.zip');await writeFile(zip,archive,{mode:0o600});
    await new OwnedProcess('/usr/bin/unzip',['-j',zip,pins.server.member,'-d',directory],directory).finish('owned Gotify extraction',10_000);
    const binary=join(directory,pins.server.member),bytes=await readFile(binary);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(pins.server.executableSha256);await chmod(binary,0o500);
    const relay=await startOwnedRelay(directory,children),{ca}=relay;
    const httpsPort=await freePort();let httpPort=await freePort();while(httpPort===httpsPort)httpPort=await freePort();
    const origin=`https://localhost:${httpsPort}`,password=randomUUID();
    const server=new OwnedProcess(binary,[],directory,gotifyServerEnvironment(directory,httpsPort,httpPort,password));children.push(server);
    await until('Gotify health',async()=>{try{return await jsonRequest(origin,'/health','GET',undefined,undefined,ca);}catch{return undefined;}});
    const basic=`Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;
    const application=await jsonRequest(origin,'/application','POST',basic,{name:'owned-relay'},ca);
    const reader=await jsonRequest(origin,'/client','POST',basic,{name:'owned-desktop'},ca);
    const relayOrigin=await relay.configure({origin,applicationToken:application.token}),alias='private-owned-host';
    const {publish}=await relaySource(relayOrigin,relay.admin,alias);
    const front=await httpsFront(relay,origin,servers,ca);
    gui=await NativeGui.startWithGotifyRoot(ca);await gui.assertDisposableCredential('empty');
    const notifications=await gui.notificationServer(),browser=gui.browser!;
    const {preferences,panel}=await openRemoteNotifications(gui);
    await (await panel.$('input[type="url"]')).setValue(front.origin);
    await (await panel.$('input[type="password"]')).setValue(reader.token);
    await (await panel.$('button=Connect')).click();
    await (await panel.$('button=Pause')).waitForDisplayed({timeout:20_000});await gui.assertDisposableCredential('saved');
    const records=()=>shown(notifications);
    await jsonRequest(origin,'/message','POST',undefined,{title:'lazysh',message:`${'a'.repeat(65)}: needs_attention`,priority:5},ca,{'X-Gotify-Key':application.token});
    const beforeOversized=front.seen.started;
    await browser.waitUntil(async()=>front.seen.finished>beforeOversized,{timeout:20_000});await new Promise(yes=>setTimeout(yes,250));expect(records()).toHaveLength(0);
    await publish();await browser.waitUntil(async()=>records().length===1,{timeout:20_000});
    expect(records()[0]).toMatchObject({summary:'lazysh · Needs you',body:'An agent needs your attention.'});
    expect(JSON.stringify(records()[0])).not.toContain(alias);
    expect(records()[0].actions).toEqual(expect.arrayContaining(['open-session','Open session']));
    notifications.child.stdin!.write(`invoke ${records()[0].id} open-session\n`);
    await browser.waitUntil(async()=>notifications.stdout.includes('"event":"invoked"'),{timeout:10_000});
    expect(await preferences.isDisplayed()).toBe(true);
    await (await panel.$('button=Pause')).click();await (await panel.$('button=Resume')).waitForDisplayed();
    await new Promise(yes=>setTimeout(yes,250));const pausedRequests=front.seen.finished;await publish();await new Promise(yes=>setTimeout(yes,17_000));expect(front.seen.finished).toBe(pausedRequests);expect(records()).toHaveLength(1);
    await (await panel.$('button=Resume')).click();await (await panel.$('button=Pause')).waitForDisplayed();
    await publish();await browser.waitUntil(async()=>records().length===2,{timeout:20_000});
    await (await panel.$('button=Remove from this computer')).click();await (await panel.$('button=Connect')).waitForDisplayed();
    await gui.assertDisposableCredential('empty');
  } finally {
    await stopOwnedRemote(gui,servers,children,directory);
  }
},180_000);
