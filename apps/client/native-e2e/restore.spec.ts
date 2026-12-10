import {ownedRmux,rmux,rmuxClients,rmuxProbe,rmuxSocketExists} from './rmuxPane';
import {SshFixture} from '../../../tests/support/sshFixture';
import {expect,it} from 'vitest';
import {join} from 'node:path';
import {HerdrFixture,herdrTools} from '../../../tests/support/androidHerdr';
import {NativeGui} from './fixture';
import {expectManagedHerdrClient,openOwnedRememberedSsh,ownedSshGui,typeText,workspaceAction} from './sshUi';
import {probePane} from './tmuxPane';
import {muxKits,type MuxKit} from './muxKits';
import {observeZellijRedraw,zellijSessions} from './zellijPane';

const fixture=ownedSshGui();

/** Enters `kit`'s multiplexer through the app, kills the app once its descriptor is on disk and relaunches it to the restore offer. */
async function relaunchedAfterKill(kit:Pick<MuxKit,'kind'|'probe'|'clients'>,ssh:SshFixture,fixtureOwner:Pick<SshFixture,'stop'>=ssh) {
  fixture.captureSafe=false;
  fixture.ssh=fixtureOwner;
  const gui=fixture.gui=await NativeGui.startWithDisposableVault();
  const name=`restore-${ssh.nonce.slice(0,12)}`;
  const clients=()=>kit.clients(ssh,name);
  if(kit.kind==='rmux')await rmux(ssh,['new-session','-d','-s',name]);
  const opened=await openOwnedRememberedSsh(gui,ssh,kit.kind==='rmux'?undefined:{kind:kit.kind,name});
  const {browser}=opened;
  let terminal=opened.terminal;
  if(kit.kind==='rmux') {
    await workspaceAction(gui,'Sessions');
    const panel=await browser.$('[aria-label="Multiplexer workspaces"]');await panel.waitForDisplayed({timeout:20_000});
    const browse=await panel.$('button=Browse rmux sessions');await browse.waitForDisplayed({timeout:20_000});await browse.click();
    const attach=await panel.$(`button=Attach ${name}`);await attach.waitForDisplayed({timeout:20_000});await attach.click();
    terminal=await browser.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`);
    await terminal.waitForDisplayed({timeout:20_000});
  }
  await gui.assertDisposableCredential('saved');
  gui.stage=`owned ${kit.kind} pane identity before kill`;
  const before=await probePane(browser,terminal,'BEFORE',`Owned ${kit.kind} pane identity was not observed`,kit.probe);
  expect(await clients()).toBe(1);
  const {owner,relaunched,restore}=await killAndRelaunchToOffer(gui,name,clients,kit.kind);
  return {ssh,gui,name,clients,before,owner,relaunched,restore};
}

async function killAndRelaunchToOffer(gui:NativeGui,name:string,clients:()=>Promise<number>,kind:string) {
  const browser=gui.browser!;
  gui.stage='owned workspace descriptor on disk';
  // Kill only after WebKit has written the descriptor; page memory alone would not survive.
  await browser.waitUntil(()=>gui.profileContains(name),{timeout:20_000,interval:250,timeoutMsg:'Workspace descriptor was not written to the owned profile'});

  gui.stage='owned application kill and relaunch';
  const owner=await gui.killAndRelaunch();
  const relaunched=gui.browser!;
  // A dead multiplexer server must not read as a lingering client.
  let clientFailure:unknown;
  await relaunched.waitUntil(async()=>{
    try{const attached=await clients();clientFailure=undefined;return attached===0;}catch(error){clientFailure=error;return false;}
  },{timeout:20_000,timeoutMsg:`Killed application left its ${kind} client attached`}).catch(error=>{
    throw clientFailure?new Error(`Owned ${kind} server unavailable after the application kill`,{cause:clientFailure}):error;
  });
  const banner=await relaunched.$('.workspace-restore');await banner.waitForDisplayed({timeout:30_000});
  const restore=await banner.$('button=Restore previous workspace');
  // Restore stays disabled until the saved hosts load; a click before that is a no-op.
  await restore.waitForEnabled({timeout:20_000});
  for(const canvas of await relaunched.$$('.terminal-canvas .xterm-screen'))expect(await canvas.isDisplayed()).toBe(false);
  // Relaunch alone never reconnects or attaches; the pane keeps running unattended.
  expect(await clients()).toBe(0);
  return {owner,relaunched,restore};
}

it.each(muxKits)('restores the same durable $kind pane after the app is killed, only after explicit restore',async kit=>{
  const {ssh,gui,name,clients,before,owner,relaunched,restore}=await relaunchedAfterKill(kit,await kit.start());

  gui.stage='owned explicit workspace restore';
  await restore.click();
  const restored=await relaunched.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`);
  await restored.waitForDisplayed({timeout:20_000});
  // The multiplexer redraws the surviving pane, including the output written before the kill.
  try {
    await relaunched.waitUntil(async()=>kit.probe.identity(await restored.getText(),'BEFORE')===before,{timeout:20_000,timeoutMsg:'Restored display did not show the original pane output'});
  } catch(error) {
    if(kit.kind==='zellij')await observeZellijRedraw(ssh,name,before,'restore');
    throw error;
  }
  expect(await probePane(relaunched,restored,'AFTER','Restored pane identity was not observed',kit.probe)).toBe(before);
  expect(await clients()).toBe(1);

  gui.stage=`owned Sessions panel reports the host ${kit.kind} version`;
  const version=(await kit.version(ssh)).trim().replace(`${kit.kind} `,'');
  await workspaceAction(gui,'Sessions');
  const panel=await relaunched.$('[aria-label="Multiplexer workspaces"]');await panel.waitForDisplayed({timeout:20_000});
  await relaunched.waitUntil(async()=>(await panel.getText()).includes(`${kit.label} ${version} (`),{timeout:20_000,timeoutMsg:`Sessions panel did not show the real ${kit.kind} version`});
  await gui.assertDisposableCredential('unchanged');
  expect(await gui.appOwner()).toEqual(owner);
  expect(gui.connections).toBe(0);
});

it('restores the same durable Herdr pane after the app is killed, only after explicit restore',async()=>{
  fixture.captureSafe=false;
  const herdr=await HerdrFixture.start(herdrTools(),undefined,false,true);fixture.ssh=herdr;
  const gui=fixture.gui=await NativeGui.startWithDisposableVault();
  const clients=()=>herdr.displayClients(undefined,'ssh');
  const {browser,terminal}=await openOwnedRememberedSsh(gui,herdr.ssh,{kind:'herdr',name:herdr.name});
  await gui.assertDisposableCredential('saved');
  const panes=async()=>{
    const snapshot=JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot;
    return {focused:snapshot.focused_pane_id,panes:(snapshot.panes as {pane_id:string;terminal_id:string}[]).map(pane=>`${pane.pane_id}:${pane.terminal_id}`).sort()};
  };
  const before=await panes();
  await browser.waitUntil(async()=>(await terminal.getText()).includes('OWNED_QUESTION'),{timeout:20_000,timeoutMsg:'Original Herdr receiver was not displayed'});
  expect(await clients()).toBe(1);
  await terminal.click();await typeText(browser,'BEFORE');
  await herdr.expectBytes(Buffer.from('BEFORE'));
  const {relaunched,restore,owner}=await killAndRelaunchToOffer(gui,herdr.name,clients,'Herdr');
  await herdr.expectBytes(Buffer.from('BEFORE'));
  expect(await panes()).toEqual(before);
  await restore.click();
  const restored=await relaunched.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${herdr.name}`)}] .xterm-screen`);
  await restored.waitForDisplayed({timeout:20_000});
  await relaunched.waitUntil(async()=>await clients()===1 && (await restored.getText()).includes('OWNED_QUESTION'),{timeout:20_000,timeoutMsg:'Restore did not display the original Herdr receiver'});
  await restored.click();await typeText(relaunched,'AFTER');
  await herdr.expectBytes(Buffer.from('BEFOREAFTER'));
  expect(await panes()).toEqual(before);
  await gui.assertDisposableCredential('unchanged');
  expect(await gui.appOwner()).toEqual(owner);
  expect(gui.connections).toBe(0);
},180_000);

it('shows the multiplexer-unavailable message for a killed Zellij session and creates none',async()=>{
  const kit=muxKits.find(kit=>kit.kind==='zellij')!;
  const {ssh,gui,name,relaunched,restore}=await relaunchedAfterKill(kit,await kit.start());

  gui.stage='owned Zellij session killed while the app is closed';
  await ssh.zellij(['kill-session',name]);
  expect(await zellijSessions(ssh)).toEqual([]);

  gui.stage='owned explicit restore of a killed Zellij session';
  await restore.click();
  const failure=await relaunched.$('.global-error');
  await failure.waitForDisplayed({timeout:30_000,timeoutMsg:'Restoring a killed Zellij session showed no error'});
  expect(await failure.getText()).toContain('Cannot enter the selected multiplexer');
  // Restore never creates: no empty session replaced the killed one, and no terminal opened for it.
  expect(await zellijSessions(ssh)).toEqual([]);
  for(const canvas of await relaunched.$$('.terminal-canvas .xterm-screen'))expect(await canvas.isDisplayed()).toBe(false);
  // The descriptor stays offered, so a later restore can still reach a session that returns.
  expect(await restore.isDisplayed()).toBe(true);
  expect(gui.connections).toBe(0);
});

const rmuxKit={kind:'rmux' as const,probe:rmuxProbe,clients:rmuxClients};

it('restores the same rmux pane after an explicit workspace restore',async()=>{
  const owned=await ownedRmux();
  const {gui,name,clients,before,relaunched,restore}=await relaunchedAfterKill(rmuxKit,owned.ssh,owned);
  await restore.click();
  const tab=await relaunched.$(`//button[@role='tab' and normalize-space(.)='Owned SSH GUI host / ${name}']`);
  await tab.waitForDisplayed({timeout:30_000});await tab.click();
  const restored=await relaunched.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`);
  await restored.waitForDisplayed({timeout:20_000});
  await relaunched.waitUntil(async()=>rmuxProbe.identity(await restored.getText(),'BEFORE')===before,{timeout:20_000,timeoutMsg:'Restored rmux pane did not retain its original output'});
  expect(await probePane(relaunched,restored,'AFTER','Restored rmux pane identity was not observed',rmuxProbe)).toBe(before);
  expect(await clients()).toBe(1);
  await gui.assertDisposableCredential('unchanged');
});

it('offers to recreate a vanished rmux session only after explicit restore',async()=>{
  const owned=await ownedRmux();
  const {ssh,name,before,relaunched,restore}=await relaunchedAfterKill(rmuxKit,owned.ssh,owned);
  await rmux(ssh,['kill-server']);
  await relaunched.waitUntil(async()=>!await rmuxSocketExists(ssh),{timeout:5000,timeoutMsg:'The owned rmux socket survived server shutdown'});
  await restore.click();
  const recreate=await relaunched.$('button=Recreate session');await recreate.waitForDisplayed({timeout:30_000});
  // A non-starting observation must still fail while the old server is gone.
  await expect(rmux(ssh,['list-sessions'])).rejects.toThrow();
  expect(await rmuxSocketExists(ssh)).toBe(false);
  const target=`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`;
  for(const canvas of await relaunched.$$(target))expect(await canvas.isDisplayed()).toBe(false);
  await recreate.click();
  const terminal=await relaunched.$(target);
  await terminal.waitForDisplayed({timeout:30_000});
  expect(await probePane(relaunched,terminal,'RECREATED','Recreated rmux pane identity was not observed',rmuxProbe)).not.toBe(before);
  expect((await rmux(ssh,['list-sessions','-F','#{session_name}'])).split('\n')).toContain(name);
  expect(await rmuxClients(ssh)).toBe(1);
});

const managedBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
it.skipIf(!managedBinary)('restores the same guarded managed Herdr pane after the app is killed',async()=>{
  fixture.captureSafe=false;
  const herdr=await HerdrFixture.start({...herdrTools(),herdrBinary:managedBinary!},undefined,false,true);
  fixture.ssh=herdr;
  const {ssh,name}=herdr,managed=await herdr.installManagedBinary(managedBinary!);
  const gui=fixture.gui=await NativeGui.startWithDisposableVault();
  gui.stage='owned managed Herdr attachment before kill';
  const {browser,terminal}=await openOwnedRememberedSsh(gui,ssh,{kind:'herdr',name,backend:'managed'});
  await gui.assertDisposableCredential('saved');
  await expectManagedHerdrClient(browser,herdr,managed);
  await terminal.click();
  await typeText(browser,'before');
  await herdr.expectBytes(Buffer.from('before'));

  const key='lazysh.workspace.v1';
  const descriptor=await browser.execute(key=>localStorage.getItem(key),key);
  expect(JSON.parse(descriptor??'[]')).toContainEqual(expect.objectContaining({attached:{kind:'herdr',name,backend:'managed'}}));
  await browser.waitUntil(()=>gui.profileContains(key),{timeout:20_000,timeoutMsg:'Managed workspace descriptor was not written to disk'});

  gui.stage='owned managed Herdr application kill and relaunch';
  const owner=await gui.killAndRelaunch();
  const relaunched=gui.browser!;
  await relaunched.waitUntil(async()=>await herdr.displayClients(managed,'ssh')===0,{timeout:20_000,timeoutMsg:'Killed application left its guarded managed Herdr client attached'});
  const banner=await relaunched.$('.workspace-restore');
  await banner.waitForDisplayed({timeout:30_000});
  const restore=await banner.$('button=Restore previous workspace');
  await restore.waitForEnabled({timeout:20_000});
  expect(await herdr.displayClients(managed,'ssh')).toBe(0);
  expect(await herdr.displayClients(join(ssh.directory,'bin/herdr'),'ssh')).toBe(0);
  for(const canvas of await relaunched.$$('.terminal-canvas .xterm-screen'))expect(await canvas.isDisplayed()).toBe(false);
  await herdr.expectBytes(Buffer.from('before'));

  gui.stage='owned explicit managed Herdr restore';
  await restore.click();
  const restored=await relaunched.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI host / ${name}`)}] .xterm-screen`);
  await restored.waitForDisplayed({timeout:20_000});
  await expectManagedHerdrClient(relaunched,herdr,managed);
  await restored.click();
  await typeText(relaunched,'after');
  await herdr.expectBytes(Buffer.from('beforeafter'));
  await gui.assertDisposableCredential('unchanged');
  expect(await gui.appOwner()).toEqual(owner);
},180_000);
