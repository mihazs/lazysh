import {expect,it} from 'vitest';
import {sendFromView,startSeeded} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const status='section[aria-label="Background work"]';

it('opens a running workflow from the Agent view and stops it from its detail view',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;

  agent.gui.stage='owned workflow launched from the Agent view';
  await sendFromView(agent,view,'workflow hold');
  await agent.waitFor('WORKFLOW');
  const panel=await view.$(status);
  await panel.waitForDisplayed({timeout:30_000,timeoutMsg:`No background work is shown: ${(await view.getText()).slice(-300)}`});
  const badge=await panel.$('button*=workflow');
  await badge.waitForDisplayed({timeout:30_000,timeoutMsg:`The workflow is not counted: ${(await view.getText()).slice(-300)}`});
  await badge.click();
  const row=await panel.$('button*=review-flow');
  await row.waitForDisplayed({timeout:30_000});
  await row.click();

  agent.gui.stage='owned workflow detail view';
  const detail=await view.$('.agent-workflow-explorer');
  await detail.waitForDisplayed({timeout:30_000});
  for(const text of ['Running','Plan','Planner','1 agents','3 tool calls'])
    await browser.waitUntil(async()=>(await detail.getText()).includes(text),{timeout:30_000,timeoutMsg:`The detail view does not show ${text}: ${await detail.getText()}`});

  agent.gui.stage='owned Stop from the workflow detail view';
  const stop=await detail.$('button[aria-label="Stop review-flow"]');
  await stop.waitForDisplayed({timeout:30_000,timeoutMsg:`No Stop for the running workflow: ${await detail.getText()}`});
  await stop.click();
  await (await detail.$('button=Ask the agent to stop it')).click();
  await agent.waitFor('WORKFLOW_STOPPED');
  await browser.waitUntil(async()=>(await (await detail.$('.agent-workflow-totals')).getText()).startsWith('Stopped'),{timeout:30_000,timeoutMsg:`The stopped run is not shown as stopped: ${await detail.getText()}`});
  expect((await agent.log()).filter(row=>row.startsWith('WORKFLOW'))).toEqual(['WORKFLOW','WORKFLOW_STOPPED']);
},300_000);
