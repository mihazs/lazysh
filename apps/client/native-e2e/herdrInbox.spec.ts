import {constants} from 'node:fs';
import {mkdir,open,readFile,readlink,symlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {HerdrFixture,herdrTools,waitForHerdrAgent} from '../../../tests/support/androidHerdr';
import {descendants,identity,sameIdentity,type OwnedPid} from '../../../tests/support/ownedProcess';
import {NativeGui} from './fixture';
import {challengeOwnedSsh,openOwnedSsh,ownedSshGui,workspaceAction} from './sshUi';

const fixture=ownedSshGui();
/** Admit only the fixture SSH daemon's live stream using its private companion image. */
async function streams(herdr:HerdrFixture):Promise<OwnedPid[]> {
  const root=await herdr.ssh.daemon.liveIdentity();if(!root)throw new Error('Owned SSH daemon unavailable');
  const found:OwnedPid[]=[];
  for(const process of await descendants(root)) {
    try {
      const image=await readlink(`/proc/${process.pid}/exe`);
      const args=(await readFile(`/proc/${process.pid}/cmdline`)).toString().split('\0').filter(Boolean);
      if(image===join(herdr.ssh.directory,'bin/lazysh-agent') && args.includes('herdr-events') && args.includes(herdr.name) && await sameIdentity(process))found.push(process);
    } catch(error) {if(!['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
  }
  return found;
}

it('delivers a real Herdr event to the inbox without opening a Herdr view and deduplicates its hook',async()=>{
  const herdr=await HerdrFixture.start(herdrTools(),undefined,false,true);fixture.ssh=herdr;
  const {agent}=herdr.metadata();
  const created=JSON.parse(await herdr.run(['tab','create','--workspace',agent.workspaceId,'--cwd',herdr.ssh.directory,'--no-focus'])).result;
  const pane=created.root_pane.pane_id as string,tab=created.tab.tab_id as string;
  const codex=join(herdr.ssh.directory,'bin/codex');await symlink(join(herdr.ssh.directory,'bin/owned-terminal-receiver'),codex);
  const receiverDir=join(herdr.ssh.directory,'inbox-receiver');await mkdir(receiverDir,{mode:0o700});
  await herdr.run(['pane','run',pane,`exec '${codex}' '${receiverDir}'`]);
  await waitForHerdrAgent(herdr,pane,'codex');
  const session='11111111-1111-4111-8111-111111111111';
  await herdr.run(['pane','report-agent-session',pane,'--source','herdr:codex','--agent','codex','--agent-session-id',session]);
  const pid=Number((await readFile(join(receiverDir,'receiver-pid'),'utf8')).trim());
  const receiver=await identity(pid);if(!receiver)throw new Error('Owned agent receiver identity unavailable');
  const image=await stat(`/proc/${pid}/exe`), expected=await stat(join(herdr.ssh.directory,'bin/owned-terminal-receiver'));
  if(image.dev!==expected.dev||image.ino!==expected.ino||!await sameIdentity(receiver))throw new Error('Owned agent receiver image changed');
  const gui=fixture.gui=await NativeGui.start();const server=await gui.notificationServer();
  const {browser,terminal,owner}=await openOwnedSsh(gui,herdr.ssh);fixture.captureSafe=true;
  await challengeOwnedSsh(gui,herdr.ssh,terminal,owner);
  const openInbox=async()=>{await workspaceAction(gui,'Preferences');const prefs=await browser.$('[role="dialog"][aria-label="Preferences"]');await prefs.waitForDisplayed();await (await prefs.$('button[data-settings-target="inbox"]')).click();const inbox=await browser.$('[data-settings-page="inbox"]');await inbox.waitForDisplayed();return inbox;};
  let inbox=await openInbox();
  await (await inbox.$('label*=Monitor connected hosts')).click();
  await (await inbox.$('button=Enable system notifications')).click();
  await (await inbox.$('button=Pause system notifications')).waitForDisplayed();
  await (await browser.$('button[aria-label="Close Preferences"]')).click();
  expect(await browser.$('.herdr-navigation:not([hidden])').isDisplayed()).toBe(false);
  gui.stage='monitor owns Herdr stream without Herdr view';
  await browser.waitUntil(async()=>(await streams(herdr)).length===1,{timeout:40_000,timeoutMsg:'Owned Herdr monitor stream did not start'});
  const original=(await streams(herdr))[0];
  await new Promise(resolve=>setTimeout(resolve,1500));
  // Emit the stub's status title only through the verified owned receiver's terminal.
  const terminalOutput=await open(`/proc/${pid}/fd/1`,constants.O_WRONLY|constants.O_NOCTTY);
  try {const tty=await terminalOutput.stat(),current=await stat(`/proc/${pid}/fd/1`);if(!tty.isCharacterDevice()||tty.dev!==current.dev||tty.ino!==current.ino||!await sameIdentity(receiver))throw new Error('Owned agent terminal changed');await terminalOutput.write('\x1b]0;Action Required\x07');} finally {await terminalOutput.close();}
  await browser.waitUntil(async()=>JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.agents.find((row:{pane_id:string})=>row.pane_id===pane)?.agent_status==='blocked',{timeout:10_000,timeoutMsg:'Owned agent title did not reach blocked'});
  const notifications=()=>server.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line) as {event:string;summary?:string}).filter(row=>row.event==='notify');
  await browser.waitUntil(()=>notifications().length===1,{timeout:20_000,timeoutMsg:'Owned Herdr attention notification was not delivered'});
  expect(notifications()[0].summary).toBe('lazysh · Needs you');
  inbox=await openInbox();const rows=await inbox.$$('.inbox-group[data-state="needs_attention"] article.inbox-row');expect(rows).toHaveLength(1);expect(await (await rows[0].$('strong')).getText()).toBe('Codex');
  const details=await inbox.$('details.inbox-settings');if(await details.getAttribute('open')===null)await (await details.$('summary')).click();
  await (await inbox.$('button=Pause system notifications')).click();
  // Changing the notification setting persists the live row so its pane binding can be inspected.
  const stored=await browser.execute(()=>JSON.parse(localStorage.getItem('lazysh.inbox.v1')??'{}'));
  expect(stored.rows.filter((row:{state:string})=>row.state==='needs_attention')).toMatchObject([{agent:'Codex',agentSessionId:session,paneId:`herdr:${herdr.name}:${pane}`}]);
  await (await inbox.$('button=Enable system notifications')).click();
  const ingest=await herdr.ssh.client(true,`'${join(herdr.ssh.directory,'bin/lazysh-agent')}' ingest --agent codex`);
  ingest.child.stdin!.end(JSON.stringify({hook_event_name:'PermissionRequest',session_id:session,cwd:herdr.ssh.directory}));
  await ingest.finish('owned companion hook report',10_000);
  await (await inbox.$('button[aria-label="Refresh inbox"]')).click();
  const previous=stored.rows.find((row:{agentSessionId:string})=>row.agentSessionId===session).eventId;
  await browser.waitUntil(async()=>{const now=await browser.execute(()=>JSON.parse(localStorage.getItem('lazysh.inbox.v1')??'{}'));return now.rows?.some((row:{agentSessionId:string;eventId:string})=>row.agentSessionId===session&&row.eventId!==previous);},{timeout:20_000,timeoutMsg:'Owned hook was not collected'});
  expect(await inbox.$$('.inbox-group[data-state="needs_attention"] article.inbox-row')).toHaveLength(1);expect(notifications()).toHaveLength(1);
  const settings=await inbox.$('details.inbox-settings');if(await settings.getAttribute('open')===null)await (await settings.$('summary')).click();
  await (await inbox.$('label*=Monitor connected hosts')).click();
  await browser.waitUntil(async()=>!(await sameIdentity(original))&&(await streams(herdr)).length===0,{timeout:20_000,timeoutMsg:'Owned Herdr monitor stream survived monitoring off'});
  await herdr.run(['tab','close',tab]);
  await browser.waitUntil(async()=>!await sameIdentity(receiver),{timeout:10_000,timeoutMsg:'Owned stand-in survived its tab'});
  expect(await gui.appOwner()).toEqual(owner);await herdr.expectBytes(Buffer.alloc(0));
},180_000);
