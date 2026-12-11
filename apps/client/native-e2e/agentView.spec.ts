import {expect,it} from 'vitest';
import {NativeGui} from './fixture';
import {SshFixture} from '../../../tests/support/sshFixture';
import {openOwnedSsh,ownedSshGui,typeText,workspaceAction} from './sshUi';
import {paneIdentity,probePane,tmuxClients} from './tmuxPane';

const fixture=ownedSshGui();

it('returns from Agent view and Transcript to the same tmux pane and scroll position',async()=>{
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true,tmux:true});
  const gui=fixture.gui=await NativeGui.start();
  const name=`agent-${ssh.nonce.slice(0,12)}`;
  const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name});
  gui.stage='owned tmux pane before the Agent view';
  const pane=await probePane(browser,terminal,'BEFORE','Owned tmux pane identity was not observed');
  // History size and cursor change with any byte written to the pane or any reflow of its scrollback.
  const history=()=>ssh.tmux(['display-message','-p','-t',name,'#{history_size}:#{cursor_x}:#{cursor_y}']);
  const before=await history();
  expect(await tmuxClients(ssh)).toBe(1);
  const switcher=await browser.$('div[role="group"][aria-label="Session view"]');
  await switcher.waitForDisplayed({timeout:20_000});

  gui.stage='owned Agent view of the same tmux pane';
  await (await switcher.$('button[aria-label="Agent"]')).click();
  const agent=await browser.$('section.agent-view:not([hidden])');
  await agent.waitForDisplayed({timeout:20_000});
  await terminal.waitForDisplayed({reverse:true});
  // The native empty state explains the missing conversation; ordinary Session view navigation remains available.
  await browser.waitUntil(async()=>(await agent.getText()).includes('No agent conversation for this terminal.'),{timeout:20_000,timeoutMsg:'The native empty Agent view was not shown'});
  expect(await agent.$$('button=Show terminal')).toHaveLength(0);
  expect(await history()).toBe(before);

  gui.stage='owned terminal after the Agent view';
  await (await switcher.$('button[aria-label="Terminal"]')).click();
  await terminal.waitForDisplayed({timeout:20_000});
  expect(paneIdentity(await terminal.getText(),'BEFORE')).toBe(pane);
  expect(await history()).toBe(before);
  expect(await tmuxClients(ssh)).toBe(1);
  expect(await probePane(browser,terminal,'AFTER','Pane identity after the Agent view was not observed')).toBe(pane);
  // Fill the owned pane and leave tmux copy mode above the newest line before opening Transcript.
  await terminal.click();await typeText(browser,"for i in $(seq 1 120); do echo CHAT_RETURN_$i; done\n");
  await browser.waitUntil(async()=> (await terminal.getText()).includes('CHAT_RETURN_120'),{timeout:20_000,timeoutMsg:'Owned pane did not print history'});
  await ssh.tmux(['copy-mode','-u','-t',name]);
  const scroll=async()=>Number((await ssh.tmux(['display-message','-p','-t',name,'#{scroll_position}'])).trim());
  const scrollBefore=await scroll();expect(scrollBefore).toBeGreaterThan(0);
  const transcriptHistory=await history();
  gui.stage='owned Transcript and return to the same tmux pane';
  await workspaceAction(gui,'Transcript');
  await terminal.waitForDisplayed({reverse:true});
  expect(await history()).toBe(transcriptHistory);expect(await scroll()).toBe(scrollBefore);
  await (await browser.$('button[aria-label="Return to terminal"]')).click();
  await terminal.waitForDisplayed({timeout:20_000});
  expect(await history()).toBe(transcriptHistory);expect(await scroll()).toBe(scrollBefore);
  expect(await tmuxClients(ssh)).toBe(1);
  await ssh.tmux(['send-keys','-X','-t',name,'cancel']);
  expect(await probePane(browser,terminal,'CHAT','Pane identity after Transcript was not observed')).toBe(pane);
  // Launch the marker in the new owned pane rather than typing before its shell is ready.
  const other=(await ssh.tmux(['split-window','-d','-P','-F','#{pane_id}','-t',name,"printf 'EXTERNAL_PANE_READY\\n'; exec /bin/sh -i"])).trim();
  await browser.waitUntil(async()=> (await ssh.tmux(['capture-pane','-p','-t',other])).split('\n').some(line=>line.trim()==='EXTERNAL_PANE_READY'),{timeout:20_000});
  gui.stage='external tmux pane change while Transcript is open';
  await workspaceAction(gui,'Transcript');
  await terminal.waitForDisplayed({reverse:true});
  await ssh.tmux(['select-pane','-t',other]);
  const active=()=>ssh.tmux(['display-message','-p','-t',name,'#{pane_id}']);
  const contents=()=>ssh.tmux(['capture-pane','-p','-t',other]);
  expect((await active()).trim()).toBe(other);
  const beforeReturn=await contents();
  const original=()=>ssh.tmux(['capture-pane','-p','-t',pane.split(':')[0]!]);
  const originalBeforeReturn=await original();
  await (await browser.$('button[aria-label="Return to terminal"]')).click();
  await terminal.waitForDisplayed({timeout:20_000});
  await browser.waitUntil(async()=> (await terminal.getText()).includes('EXTERNAL_PANE_READY'),{timeout:20_000});
  expect((await active()).trim()).toBe(other);
  expect(await contents()).toBe(beforeReturn);
  expect(await original()).toBe(originalBeforeReturn);
  expect(await tmuxClients(ssh)).toBe(1);
},240_000);
