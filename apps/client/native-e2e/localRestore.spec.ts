import {afterEach,expect,it} from 'vitest';
import {join} from 'node:path';
import {chmod,copyFile,mkdir} from 'node:fs/promises';
import {NativeGui} from './fixture';
import {workspaceAction,workspaceToolNames} from './sshUi';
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

async function ownedLocalTmux(name:string) {
  const binary=process.env.LAZYSH_TEST_TMUX;
  if(!binary?.startsWith('/'))throw new Error('An explicit pinned tmux binary is required');
  gui=await NativeGui.start();
  const owned=gui,browser=owned.browser!,runtime=join(owned.directory,'runtime'),home=join(owned.directory,'home');
  // The GUI's private PATH starts here; use the same supported tmux binary on both sides.
  const bin=join(owned.directory,'bin');await mkdir(bin,{mode:0o700,recursive:true});
  const tool=join(bin,'tmux');await copyFile(binary,tool);await chmod(tool,0o700);
  const env={PATH:`${bin}:/usr/bin:/bin`,HOME:home,TMPDIR:runtime,SHELL:'/bin/sh',LANG:'C'};
  const socketDir=join(runtime,`tmux-${process.getuid!()}`);await mkdir(socketDir,{mode:0o700});
  const socket=join(socketDir,'default');
  tmux=args=>new OwnedProcess(tool,['-S',socket,...args],owned.directory,env).finish('owned local tmux',10_000);
  await tmux(['new-session','-d','-s',name,'-n','first']);
  expect(await tmux(['list-sessions','-F','#{session_name}'])).toContain(name);
  const clients=async()=>(await tmux!(['list-clients','-F','#{client_tty}'])).split('\n').filter(Boolean).length;
  return {owned,browser,home,clients,run:tmux};
}

async function attachLocalTmux(owned:NativeGui,name:string) {
  const browser=owned.browser!;
  await (await browser.$('.terminal-canvas .xterm-screen')).waitForDisplayed({timeout:20_000});
  await workspaceAction(owned,'Sessions');
  const panel=await browser.$('[aria-label="Multiplexer workspaces"]');await panel.waitForDisplayed({timeout:20_000});
  const attach=await panel.$(`button=Attach ${name}`);
  try {await attach.waitForDisplayed({timeout:20_000});} catch {throw new Error(`Local Sessions panel: ${await panel.getText()}; fixture sessions: ${await tmux!(['list-sessions','-F','#{session_name}'])}`);}
  await attach.click();
  const terminal=await browser.$(`.terminal-canvas[aria-label="Terminal for Local terminal / ${name}"] .xterm-screen`);
  await terminal.waitForDisplayed({timeout:20_000});
  return terminal;
}

it('restores the same local tmux pane only after the explicit restore action',async()=>{
  const name='local-restore';
  const {owned,browser,home,clients}=await ownedLocalTmux(name);
  owned.stage='open local tmux';
  await owned.secondary(['--dir',home]);
  const terminal=await attachLocalTmux(owned,name);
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

it('opens an owned local tmux from This device and jumps to the exact second window',async()=>{
  const name='local-jump';
  const {owned,browser,run}=await ownedLocalTmux(name);
  await run(['new-window','-d','-t',name,'-n','second']);
  const panes=async()=>(await run(['list-panes','-s','-t',name,'-F','#{window_name}=#{pane_id}:#{pane_pid}'])).trim().split('\n').sort();
  const originals=await panes();
  expect(originals).toHaveLength(2);
  owned.stage='open This device from the Connections view';
  const open=await browser.$('button=Open local terminal');
  await open.waitForEnabled({timeout:20_000});await open.click();
  const terminal=await attachLocalTmux(owned,name);
  const before=await probePane(browser,terminal,'FIRST','Owned local first tmux pane was not observed');
  expect(originals).toContain(`first=${before}`);

  owned.stage='Jump To on the bound local tmux display';
  await browser.waitUntil(async()=>(await workspaceToolNames(owned)).includes('Jump To'),{timeout:20_000,timeoutMsg:'Local tmux Jump To was not offered'});
  await workspaceAction(owned,'Jump To');
  const panel=await browser.$('section[aria-label="tmux Jump To"]');await panel.waitForDisplayed({timeout:20_000});
  await (await panel.$('button=1: second')).click();
  await browser.waitUntil(async()=>(await run(['display-message','-p','-t',name,'#{window_name}'])).trim()==='second',{timeout:20_000,timeoutMsg:'Local tmux did not switch to the second window'});
  const after=await probePane(browser,terminal,'SECOND','Owned local second tmux pane was not observed');
  expect(after).not.toBe(before);
  expect(originals).toContain(`second=${after}`);
  expect(await panes()).toEqual(originals);
  expect(owned.connections).toBe(0);
},180_000);
