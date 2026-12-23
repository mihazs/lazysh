import {afterEach,expect,it} from 'vitest';
import {join} from 'node:path';
import {chmod,copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {NativeGui} from './fixture';
import {typeText,workspaceAction,workspaceToolNames} from './sshUi';
import {probePane} from './tmuxPane';
import {refreshAgents} from './agentBoardUi';
import {modifiedRepository,reviewLocalFilesAndDiff} from './localReview';
import {OwnedProcess} from '../../../tests/support/ownedProcess';

let gui:NativeGui|undefined;
let tmux:((args:string[])=>Promise<string>)|undefined;
afterEach(async context=>{
  const owned=gui;gui=undefined;
  if(!owned)return;
  if(context.task.result?.state==='fail')console.error(`Owned local tmux failure stage: ${owned.stage}`);
  try {if(tmux)await tmux(['kill-server']);} finally {tmux=undefined;await owned.stop();}
});

async function privateLocalTmux(owned:NativeGui) {
  const binary=process.env.LAZYSH_TEST_TMUX;
  if(!binary?.startsWith('/'))throw new Error('An explicit pinned tmux binary is required');
  const browser=owned.browser!,runtime=join(owned.directory,'runtime'),home=join(owned.directory,'home');
  // The GUI's private PATH starts here; use the same supported tmux binary on both sides.
  const bin=join(owned.directory,'bin');await mkdir(bin,{mode:0o700,recursive:true});
  const tool=join(bin,'tmux');await copyFile(binary,tool);await chmod(tool,0o700);
  const env={PATH:`${bin}:/usr/bin:/bin`,HOME:home,TMPDIR:runtime,SHELL:'/bin/sh',LANG:'C'};
  const socketDir=join(runtime,`tmux-${process.getuid!()}`);await mkdir(socketDir,{mode:0o700});
  const socket=join(socketDir,'default');
  tmux=args=>new OwnedProcess(tool,['-S',socket,...args],owned.directory,env).finish('owned local tmux',10_000);
  const run=tmux;
  const clients=async()=>(await run(['list-clients','-F','#{client_tty}'])).split('\n').filter(Boolean).length;
  return {owned,browser,home,socket,clients,run};
}

async function ownedLocalTmux(name:string) {
  gui=await NativeGui.start();
  const owned=await privateLocalTmux(gui);
  await owned.run(['new-session','-d','-s',name,'-n','first']);
  expect(await owned.run(['list-sessions','-F','#{session_name}'])).toContain(name);
  return owned;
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

it('switches a reported running local agent without losing its tmux pane or output',async()=>{
  const companion=process.env.LAZYSH_TEST_AGENT_BIN;
  if(!companion?.startsWith('/'))throw new Error('An explicit owned companion binary is required');
  gui=await NativeGui.startWithCompanion(await readFile(companion));
  const {owned,browser,home,socket,run}=await privateLocalTmux(gui);
  const name='local-agent-follow',ledger=join(home,'owned.log'),state=join(home,'.local/state/lazysh');
  const standIn=join(home,'owned-claude.sh'),paneScript=join(home,'owned-pane');
  await mkdir(state,{recursive:true,mode:0o700});
  await copyFile(join(import.meta.dirname,'../src-tauri/src/tmux_agent_session_agent.sh'),standIn);
  await writeFile(paneScript,[
    '#!/bin/sh',
    'i=0; while [ "$i" -lt 120 ]; do echo OWNED_LOCAL_PREVIOUS_$i; i=$((i+1)); done',
    `exec bash "${standIn}" "${join(home,'owned-transcript.jsonl')}" "${ledger}" "${join(owned.directory,'data/lazysh/companion/lazysh-agent')}" "${state}" report`,
  ].join('\n')+'\n',{mode:0o700});
  // Starting tmux inside the GUI's local shell makes the server PID visible to the app and its hook.
  await writeFile(join(home,'owned-start'),
    `tmux -S "${socket}" -f /dev/null new-session -d -s ${name} -n first "${paneScript}"\n`,{mode:0o700});
  owned.stage='start tmux from the owned local shell';
  await owned.secondary(['--dir',home]);
  const shell=await browser.$('.terminal-canvas .xterm-screen');
  await shell.waitForDisplayed({timeout:20_000});
  await shell.click();
  await typeText(browser,'sh ~/owned-start\n');
  await browser.waitUntil(()=>run(['has-session','-t',name]).then(()=>true,()=>false),
    {timeout:20_000,timeoutMsg:'The local shell did not start the owned tmux server'});

  owned.stage='attach the local reporting agent and start a held turn';
  const repository=await modifiedRepository(owned);
  const terminal=await attachLocalTmux(owned,name);
  const rows=()=>readFile(ledger,'utf8').then(text=>text.split('\n'));
  await browser.waitUntil(async()=>(await rows().catch(():string[]=>[])).includes('READY')&&(await terminal.getText()).includes('manual mode on'),
    {timeout:20_000,timeoutMsg:'The owned agent did not report ready and paint its mode'});
  await terminal.click();
  await typeText(browser,'hold the build\n');
  await browser.waitUntil(async()=>(await rows()).includes('HOLD'),
    {timeout:20_000,timeoutMsg:'The owned pane did not enter its held turn'});
  expect((await rows()).filter(row=>row==='SUBMIT hold the build')).toHaveLength(1);
  owned.stage='open Files and Diff from the attached local tmux terminal';
  await reviewLocalFilesAndDiff(owned,repository);
  await (await browser.$('button[aria-label="Return to terminal"]')).click();
  await terminal.waitForDisplayed({timeout:20_000});

  const terminalNode=terminal.elementId;
  const pane=async()=>{
    const [info,clients]=await Promise.all([
      run(['display-message','-p','-t',name,'#{pane_id}:#{pane_pid}:#{pane_tty}:#{history_size}']),
      run(['list-clients','-F','#{client_pid}:#{client_tty}']),
    ]);
    return {info:info.trim(),clients:clients.split('\n').filter(row=>row.includes(':/dev/pts/'))};
  };
  const history=()=>run(['capture-pane','-p','-S','-','-t',name]);
  const original=await pane(),originalHistory=await history();
  expect(original.clients).toHaveLength(1);
  expect(originalHistory).toContain('OWNED_LOCAL_PREVIOUS_0');
  const keys=()=>readFile(ledger+'.keys','utf8');
  const before=await keys();
  const switcher=await browser.$('div[role="group"][aria-label="Session view"]');
  const agentSwitch=await switcher.$('button[aria-label="Agent"]');
  const terminalSwitch=await switcher.$('button[aria-label="Terminal"]');
  const view=await browser.$('section.agent-view:not([hidden])');
  const showAgent=async()=>{
    await agentSwitch.waitForEnabled({timeout:20_000});
    await agentSwitch.click();
    await view.waitForDisplayed({timeout:20_000});
    await browser.waitUntil(async()=>(await view.getText()).includes('hold the build'),
      {timeout:30_000,timeoutMsg:'The owned local report did not bind to its transcript'});
  };
  const showTerminal=async()=>{
    await terminalSwitch.click();
    await terminal.waitForDisplayed({timeout:20_000});
    const current=await browser.$(`.terminal-canvas[aria-label="Terminal for Local terminal / ${name}"] .xterm-screen`);
    expect(current.elementId).toBe(terminalNode);
  };

  owned.stage='switch the local held turn without touching the pane';
  await showAgent();
  await terminal.waitForDisplayed({reverse:true});
  expect(await (await view.$('header')).getText()).toContain('Working');
  await showTerminal();
  expect(await pane()).toEqual(original);
  expect(await history()).toBe(originalHistory);
  expect(await keys()).toBe(before);

  owned.stage='finish the same local turn while following Agent view';
  await showAgent();
  await writeFile(ledger+'.release','');
  await browser.waitUntil(async()=>(await view.getText()).includes('Finished the held work.'),
    {timeout:30_000,timeoutMsg:'The held local turn did not complete in Agent view'});
  await showTerminal();
  expect((await pane()).clients).toEqual(original.clients);
  expect(await keys()).toBe(before);

  owned.stage='see the same report on the Agents board';
  await (await browser.$('.workspace-navigation-modes button[aria-label="Agents navigation"]')).click();
  const group=await browser.$('section.agent-panel section.agent-project-group[aria-label="fixture on This device"]');
  await browser.waitUntil(async()=>{await refreshAgents(browser);return group.isDisplayed();},{timeout:30_000,interval:1000,timeoutMsg:'The local tmux agent was not listed under This device'});
  expect(owned.connections).toBe(0);
},180_000);
