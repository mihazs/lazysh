import {afterEach,expect,it} from 'vitest';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {NativeGui} from './fixture';
import {workspaceAction} from './sshUi';
import {probePane} from './tmuxPane';
import {OwnedProcess} from '../../../tests/support/ownedProcess';

let gui:NativeGui|undefined;
let tmux:((args:string[])=>Promise<string>)|undefined;
afterEach(async context=>{
  const owned=gui;gui=undefined;
  if(!owned)return;
  if(context.task.result?.state==='fail')console.error(`Owned local restore failure stage: ${owned.stage}`);
  try {if(tmux)await tmux(['kill-server']);} finally {tmux=undefined;await owned.stop();}
});

it('restores the same local tmux pane only after the explicit restore action',async()=>{
  gui=await NativeGui.start();
  const owned=gui,browser=owned.browser!,runtime=join(owned.directory,'runtime'),home=join(owned.directory,'home');
  const env={PATH:'/usr/bin:/bin',HOME:home,TMPDIR:runtime,SHELL:'/bin/sh',LANG:'C'};
  const socketDir=join(runtime,`tmux-${process.getuid!()}`);await mkdir(socketDir,{mode:0o700});
  const socket=join(socketDir,'default');
  tmux=args=>new OwnedProcess('/usr/bin/tmux',['-S',socket,...args],owned.directory,env).finish('owned local tmux',10_000);
  const name='local-restore';
  await tmux(['new-session','-d','-s',name]);
  expect(await tmux(['list-sessions','-F','#{session_name}'])).toContain(name);
  const clients=async()=>(await tmux!(['list-clients','-F','#{client_tty}'])).split('\n').filter(Boolean).length;
  owned.stage='open local tmux';
  await owned.secondary(['--dir',home]);
  await (await browser.$('.terminal-canvas .xterm-screen')).waitForDisplayed({timeout:20_000});
  await workspaceAction(owned,'Sessions');
  const panel=await browser.$('[aria-label="Multiplexer workspaces"]');await panel.waitForDisplayed({timeout:20_000});
  const attach=await panel.$(`button=Attach ${name}`);
  try {await attach.waitForDisplayed({timeout:20_000});} catch {throw new Error(`Local Sessions panel: ${await panel.getText()}; fixture sessions: ${await tmux!(['list-sessions','-F','#{session_name}'])}`);}
  await attach.click();
  const terminal=await browser.$(`.terminal-canvas[aria-label="Terminal for Local terminal / ${name}"] .xterm-screen`);
  await terminal.waitForDisplayed({timeout:20_000});
  const before=await probePane(browser,terminal,'BEFORE','Local tmux pane was not observed');
  expect(await clients()).toBe(1);
  await browser.waitUntil(()=>owned.profileContains(name),{timeout:20_000,timeoutMsg:'Local workspace descriptor was not saved'});
  owned.stage='kill and offer restore';
  await owned.killAndRelaunch();
  const relaunched=owned.browser!;
  await relaunched.waitUntil(async()=>await clients()===0,{timeout:20_000,timeoutMsg:'Local tmux client did not detach after app death'});
  const banner=await relaunched.$('.workspace-restore');await banner.waitForDisplayed({timeout:20_000});
  const restore=await banner.$('button=Restore previous workspace');await restore.waitForEnabled({timeout:20_000});
  expect(await clients()).toBe(0);
  owned.stage='explicit restore';
  await restore.click();
  let restoredTab:Awaited<ReturnType<typeof relaunched.$>>|undefined;
  await relaunched.waitUntil(async()=>{
    for(const tab of await relaunched.$$('[role="tab"]'))if((await tab.getText()).includes(`Local terminal / ${name}`)){restoredTab=tab;return true;}
    return false;
  },{timeout:20_000,timeoutMsg:'The restored local tmux tab did not appear'});
  await restoredTab!.click();
  const restored=await relaunched.$(`.terminal-canvas[aria-label="Terminal for Local terminal / ${name}"] .xterm-screen`);
  await restored.waitForDisplayed({timeout:20_000});
  await relaunched.waitUntil(async()=>(await restored.getText()).includes('BEFORE'),{timeout:20_000,timeoutMsg:'Original pane output was not restored'});
  expect(await probePane(relaunched,restored,'AFTER','Restored local pane identity was not observed')).toBe(before);
  expect(await clients()).toBe(1);
},180_000);
