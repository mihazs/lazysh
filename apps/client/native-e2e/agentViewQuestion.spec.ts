import {expect,it} from 'vitest';
import {TmuxReportingAgent} from './reportingAgent';
import {showAgent} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();

it('answers a question and approves a hook from the Agent view',async()=>{
  const agent=await TmuxReportingAgent.start(fixture),{browser}=agent;
  // Seed the reported conversation before switching; all later input is from Agent view controls.
  await agent.type('first question');
  await agent.waitFor('SUBMIT first question');
  const view=await showAgent(agent,'Answered: first question');
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  await draft.setValue('ask layout');
  await browser.waitUntil(async()=>await draft.getValue()==='ask layout',{timeout:5_000});
  const send=await view.$('button[aria-label="Send to the agent"]');
  await send.waitForEnabled({timeout:20_000});await send.click();
  await agent.waitFor('ASKING');
  const question=await view.$('section[aria-label="Question"]');
  await question.waitForDisplayed({timeout:30_000});
  const nested=await question.$('button=Nested');
  await nested.waitForEnabled({timeout:20_000});await nested.click();
  await agent.waitFor('ANSWER 2');
  await browser.waitUntil(async()=>(await view.getText()).includes('Chose Nested.'),{timeout:30_000});
  expect((await agent.log()).filter(row=>row.startsWith('ANSWER '))).toEqual(['ANSWER 2']);
  await agent.expectSubmitted(['first question','ask layout']);

  await draft.setValue('permission request');
  await browser.waitUntil(async()=>await draft.getValue()==='permission request',{timeout:5_000});
  await send.waitForEnabled({timeout:20_000});await send.click();
  await agent.waitFor('PERMISSION_ASKED');
  const keysBeforeApproval=await agent.keys();
  const approval=await view.$('section[aria-label="Pending approvals"]');
  await approval.waitForDisplayed({timeout:30_000});
  const allow=await approval.$('button.approval-allow');
  await allow.waitForEnabled({timeout:20_000});await allow.click();
  await agent.waitFor('PERMISSION allow');
  expect((await agent.log()).filter(row=>row.startsWith('PERMISSION '))).toEqual(['PERMISSION allow']);
  expect(await agent.keys()).toEqual(keysBeforeApproval);
  await agent.expectSubmitted(['first question','ask layout','permission request']);
},180_000);
