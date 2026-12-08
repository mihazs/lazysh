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
