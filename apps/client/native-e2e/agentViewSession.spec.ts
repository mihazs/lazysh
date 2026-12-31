import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {sendFromView,startSeeded,stopFromView,waitWorking} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const status='section[aria-label="Background work"]';
/** Shift+Tab as the stand-in's key log records it: only the Escape, because it reads the rest of the sequence itself and logs it as the `MODE` row. */
const shiftTab=['27'];

it('switches the permission mode, follows a background job and a sub-agent and stops a held turn from the Agent view',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;

  agent.gui.stage='owned mode switch from the Agent view';
  const keysBeforeMode=await agent.keys();
  await (await view.$('button[aria-label^="Switch permission mode"]')).click();
  await agent.waitFor('MODE accept edits on');
  await browser.waitUntil(async()=>(await view.getText()).includes('Permission mode: Accept edits'),{timeout:30_000,timeoutMsg:`The Agent view did not name the new mode: ${await view.getText()}`});
  // One tap is one Shift+Tab, and the pane's mode line moved once.
  expect((await agent.keys()).slice(keysBeforeMode.length)).toEqual(shiftTab);
  expect((await agent.log()).filter(row=>row.startsWith('MODE '))).toEqual(['MODE accept edits on']);

  agent.gui.stage='owned background job from the Agent view';
  await sendFromView(agent,view,'background hold');
  await agent.waitFor('BACKGROUND');
  // The stand-in's command has no live task record, so the panel counts it as not confirmed rather than running.
  const jobs=await view.$(`${status} button.agent-status-toggle`);
  await jobs.waitForDisplayed({timeout:30_000,timeoutMsg:`The background job is not shown: ${(await view.getText()).slice(-300)}`});
  await browser.waitUntil(async()=>/1 (running|not confirmed)/.test(await jobs.getText()),{timeout:30_000,timeoutMsg:`The job is not counted once: ${await jobs.getText()}`});
  await agent.end();
  await agent.waitFor('BACKGROUND_ENDED');
  // The panel is there only while background work is live: once the job ended it shows nothing.
  await jobs.waitForExist({reverse:true,timeout:30_000,timeoutMsg:'The ended job is still counted'});
  expect((await agent.log()).filter(row=>row.startsWith('BACKGROUND'))).toEqual(['BACKGROUND','BACKGROUND_ENDED']);

  agent.gui.stage='owned sub-agent opened from the Agent view';
  await sendFromView(agent,view,'subagent hold');
  await agent.waitFor('SUBAGENT');
  await jobs.waitForDisplayed({timeout:30_000});
  if(await jobs.getAttribute('aria-expanded')!=='true')await jobs.click();
  const open=await view.$(`${status} button.agent-status-open`);
  await open.waitForDisplayed({timeout:30_000});
  await open.click();
  const child=await view.$('div.agent-child');
  await child.waitForDisplayed({timeout:30_000});
  await browser.waitUntil(async()=>(await child.getText()).includes('Found two folders.'),{timeout:30_000,timeoutMsg:`The sub-agent's own conversation is not shown: ${await child.getText()}`});
  await agent.end();
  await agent.waitFor('SUBAGENT_ENDED');

  // Back to the conversation, then a held turn that only the two-step Stop ends.
  await (await child.$('header button')).click();
  await child.waitForExist({reverse:true,timeout:30_000});
  await sendFromView(agent,view,'hold the build');
  await agent.waitFor('HOLD');
  await waitWorking(agent,view);
  const keysBeforeStop=await stopFromView(agent,view);
  expect((await agent.keys()).slice(keysBeforeStop)).toEqual(['27']);

  // Every input came from a control of the Agent view, and the pane received each exactly once: the mode switch and the stop are the two Escapes.
  await agent.expectSubmitted(['first question','background hold','subagent hold','hold the build']);
  expect((await agent.keys()).filter(key=>key==='27')).toHaveLength(2);
  expect((await agent.log()).filter(row=>row.startsWith('INTERRUPT'))).toEqual(['INTERRUPT']);
},300_000);

it('shows the diff counts, the exit code and the plan of a turn that edits a file and runs a command in a real pane',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;

  agent.gui.stage='owned file edit and command from the Agent view';
  await sendFromView(agent,view,'change notes');
  await agent.waitFor('CHANGED_NOTES');
  await browser.waitUntil(async()=>(await view.getText()).includes('Changed the notes.'),{timeout:30_000,timeoutMsg:`The turn did not reach the Agent view: ${await view.getText()}`});
  // The stand-in really changed the file it recorded.
  expect(await readFile(join(agent.ssh.directory,'notes.txt'),'utf8')).toBe('alpha\ngamma\ndelta\n');

  await (await view.$('.agent-turn-activity > summary')).click();
  const edit=await view.$('.agent-tool[data-kind="diff"] > summary'),command=await view.$('.agent-tool[data-kind="execute"] > summary');
  await edit.waitForDisplayed({timeout:20_000});
  // WebKitWebDriver's `getText` leaves out the clipped one-line summary it paints, so the rows are read by their content.
  expect(String(await edit.getProperty('textContent'))).toContain('notes.txt');
  expect(await (await edit.$('.agent-diff-counts')).getAttribute('aria-label')).toBe('2 lines added, 1 removed');
  await edit.click();
  await browser.waitUntil(async()=>String(await (await view.$('.agent-diff-lines')).getProperty('textContent'))==='-beta\n+gamma\n+delta\n',{timeout:10_000,timeoutMsg:'The changed lines are not shown'});
  expect(String(await command.getProperty('textContent'))).toContain('grep -c beta notes.txt');
  expect(await command.getText()).toContain('exit code 1');

  const chip=await view.$('.agent-plan-chip > button');
  expect(String(await chip.getProperty('textContent'))).toBe('1 of 3Check the notes');
  await chip.click();
  const plan=await view.$('.agent-plan-chip section');
  await plan.waitForDisplayed({timeout:10_000});
  for(const step of ['Edit the notes','Check the notes','Report back'])expect(await plan.getText()).toContain(step);
  await agent.expectSubmitted(['first question','change notes']);
},300_000);

it('answers a list dialog drawn in a real pane with arrows and Enter from the Agent view',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;

  agent.gui.stage='owned model list from the Agent view';
  await sendFromView(agent,view,'model list');
  const card=await view.$('section.agent-dialog[aria-label="Dialog in the terminal"]');
  await card.waitForDisplayed({timeout:30_000,timeoutMsg:'The list dialog is not shown'});
  expect(await card.getText()).toContain('Select model');
  const before=await agent.keys();
  const option=await card.$('button[aria-label="Opus 5.5"]');
  await option.waitForEnabled({timeout:20_000});
  await option.click();
  // Two rows above the highlighted one: two Up arrows, read back, and only then Enter.
  await agent.waitFor('PICKED 2');
  await card.waitForExist({reverse:true,timeout:30_000,timeoutMsg:'The answered dialog is still shown'});
  await browser.waitUntil(async()=>(await view.getText()).includes('Took row 2 of the model list.'),{timeout:30_000});
  // The stand-in logs each arrow by its Escape and reads the rest of the sequence itself.
  const sent=(await agent.keys()).slice(before.length);
  // Enter reaches the stand-in's read as CR or LF.
  expect([sent.slice(0,-1),['10','13'].includes(sent.at(-1)!)]).toEqual([['27','27'],true]);
  await agent.expectSubmitted(['first question','model list']);
},300_000);
