import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {NativeGui} from './fixture';
import {openInboxSettings,openOwnedSsh,ownedCompanionSsh,ownedSshGui,withUiState} from './sshUi';
import {tmuxClients} from './tmuxPane';

const fixture=ownedSshGui();

it('a tap on an inbox row focuses the tmux pane its companion hook ran in',async()=>{
  const {ssh,companion}=await ownedCompanionSsh(fixture,undefined,{tmux:true});
  // The server starts from the SSH session, so its hooks and the app see the same owned state directory as the same user.
  const host=async(command:string)=>(await ssh.client(true,command)).finish('owned tmux command',10_000);
  await host("tmux new-session -d -s work -n first -x 80 -y 24 'exec sleep 600' \\; new-window -d -t '=work:' -n second 'exec sleep 600'");
  const [first,second]=(await host("tmux list-panes -s -t '=work:' -F '#{pane_id}'")).split('\n').filter(Boolean);
  const focused=async()=>(await ssh.tmux(['display-message','-p','-t','=work:','#{pane_id}'])).trim();
  expect(await focused()).toBe(first);
  // The pane's own server runs the hook, so it inherits `TMUX` as an agent's does; `#{pane_id}` avoids a literal `%`, which tmux passes through strftime.
  const report=async(pane:string,project:string)=>{
    const payload=join(ssh.directory,`inbox-${project}.json`);
    await writeFile(payload,JSON.stringify({hook_event_name:'Notification',notification_type:'permission_prompt',session_id:`inbox-${project}`,cwd:`/work/${project}`}),{mode:0o600,flag:'wx'});
    await ssh.tmux(['run-shell','-t',pane,`export TMUX_PANE='#{pane_id}'; '${companion}' ingest --agent claude < '${payload}'`]);
  };
  await report(first,'alpha');await report(second,'beta');

  const gui=fixture.gui=await NativeGui.start();
  const {browser}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name:'work'});
  fixture.captureSafe=true;
  await browser.waitUntil(async()=>await tmuxClients(ssh)>0,{timeout:20_000,timeoutMsg:'The owned tmux display did not attach'});

  const tap=async(project:string,pane:string)=>{
    gui.stage=`owned inbox tap of ${project}`;
    const open=await browser.$(`//*[@data-settings-page='inbox']//article[contains(@class,'inbox-row')][.//code[normalize-space(.)='/work/${project}']]//button[contains(@class,'inbox-open')]`);
    await withUiState(gui,async()=>{await open.waitForDisplayed({timeout:40_000});await open.waitForEnabled();await open.click();},
      ()=>browser.execute(()=>JSON.parse(localStorage.getItem('lazysh.inbox.v1')??'{}').rows));
    await browser.waitUntil(async()=>await focused()===pane,{timeout:20_000,timeoutMsg:`The tap did not focus the pane of ${project}`});
    // The tap leaves Preferences and opens the session the row belongs to.
    // Asked of the page: a `$` of the closing dialog fails with "stale element reference" when the node leaves mid-lookup.
    await browser.waitUntil(()=>browser.execute(()=>!document.querySelector('[role="dialog"][aria-label="Preferences"]')?.getClientRects().length),{timeoutMsg:'The tap did not close Preferences'});
  };

  gui.stage='owned inbox monitoring';
  await (await (await openInboxSettings(gui)).$('label*=Monitor connected hosts')).click();
  await tap('beta',second);
  await openInboxSettings(gui);
  await tap('alpha',first);
  expect(gui.connections).toBe(0);
},240_000);
