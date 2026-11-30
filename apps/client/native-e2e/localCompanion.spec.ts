import {afterEach,expect,it} from 'vitest';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {NativeGui} from './fixture';

let fixture:NativeGui|undefined;
afterEach(async context=>{
  const owned=fixture;fixture=undefined;if(!owned)return;
  if(context.task.result?.state==='fail') {
    console.error(`Owned local companion GUI failure stage: ${owned.stage}`);
    try{await owned.screenshot();}catch{console.error('Owned GUI screenshot unavailable');}
  }
  await owned.stop();
});

it('shows a hook event of a local agent on the Agents board under This device and answers its approval, with no SSH connection',async()=>{
  // The current-source companion, as the other owned companion cases take it.
  const source=process.env.LAZYSH_TEST_AGENT_BIN;
  if(!source?.startsWith('/'))throw new Error('An owned current-source companion binary is required');
  fixture=await NativeGui.startWithCompanion(await readFile(source));
  const gui=fixture,browser=gui.browser!;
  await (await browser.$('button[aria-label="Connect to Primary GUI host"]')).waitForDisplayed({timeout:30_000});
  const home=join(gui.directory,'home'),project=join(home,'local-agent');await mkdir(project,{recursive:true});
  gui.stage='local terminal launch';
  await gui.secondary(['--dir','local-agent'],home);
  await (await browser.$('.terminal-canvas .xterm-screen')).waitForDisplayed({timeout:20_000});

  gui.stage='local Agents navigation';
  const agents=await browser.$('.workspace-navigation-modes button[aria-label="Agents navigation"]');
  await agents.waitForEnabled({timeout:20_000});await agents.click();
  const panel=await browser.$('section.agent-panel');await panel.waitForDisplayed({timeout:20_000});

  gui.stage='local companion source';
  // Setup opens Preferences > Agents over the board, and the companion note lives on that page, not inside the board.
  await (await panel.$('button.agent-tool[title="Setup"]')).click();
  // The namespace binds only the application executable, so no companion sits beside it and the managed copy the fixture placed resolves.
  const line=await browser.$('[data-settings-page="agents"]:not([hidden]) p[data-companion-source]');await line.waitForDisplayed({timeout:20_000});
  expect(await line.getAttribute('data-companion-source')).toBe('managed');
  expect(await line.getText()).toContain('Source: Managed copy.');
  await (await browser.$('button[aria-label="Close Preferences"]')).click();
  await panel.waitForDisplayed({timeout:20_000});
  // The Agents page has no Refresh button: pulling the list down and Settings > Agents > Refresh send this event.
  const refresh=()=>browser.execute(()=>{window.dispatchEvent(new CustomEvent('lazysh-agents-refresh',{detail:false}));});

  gui.stage='local lifecycle report on the Agents board';
  await gui.finishHook(gui.hook(['ingest','--agent','claude'],{hook_event_name:'UserPromptSubmit',session_id:'native-local-agent',cwd:project,prompt:'hello'}),'local lifecycle report',10_000);
  const group=await panel.$('section.agent-project-group[aria-label="local-agent on This device"]');
  await browser.waitUntil(async()=>{await refresh();return group.isDisplayed();},{timeout:30_000,interval:1000,timeoutMsg:'The local agent was not listed under This device'});
  // WebKitWebDriver reports an `overflow:hidden` element (the ellipsized host label and row tags) as empty and not displayed, so read the DOM and check the label is neither collapsed nor clipped.
  const board=await browser.execute(root=>{const host=root.querySelector<HTMLElement>('.agent-project-host');
    return {host:host?.textContent,width:host?.getBoundingClientRect().width??0,clipped:!host||host.scrollWidth>host.clientWidth,text:root.textContent};},group);
  expect(board.host).toBe('This device');
  expect(board.width).toBeGreaterThan(0);
  expect(board.clipped).toBe(false);
  expect(board.text).toContain('Claude Code');

  gui.stage='local approval answered from the GUI';
  const waiting=gui.hook(['approval-request','--agent','claude','--timeout-seconds','60'],
    {hook_event_name:'PermissionRequest',session_id:'native-local-approval',cwd:project,tool_name:'Bash',tool_input:{command:'echo local'}});
  const card=await panel.$('.approval-panel article.approval-card');
  await card.waitForDisplayed({timeout:30_000});
  expect(await card.getText()).toContain('echo local');
  await (await card.$('button.approval-allow')).click();
  const decision=JSON.parse(await gui.finishHook(waiting,'local approval decision',20_000)) as {hookSpecificOutput:{decision:{behavior:string}}};
  expect(decision.hookSpecificOutput.decision.behavior).toBe('allow');
  await card.waitForDisplayed({reverse:true,timeout:20_000});
  expect(gui.connections).toBe(0);
},180_000);
