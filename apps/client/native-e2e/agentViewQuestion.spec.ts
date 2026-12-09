import {expect,it} from 'vitest';
import {sendFromView,startSeeded} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();

it('answers a question and approves a hook from the Agent view',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;
  await sendFromView(agent,view,'ask layout');
  await agent.waitFor('ASKING');
  const question=await view.$('section[aria-label="Question"]');
  await question.waitForDisplayed({timeout:30_000});
  // The dock names each choice button by its label and draws the description inside it, so the visible text is not just the label.
  const nested=await question.$('button[aria-label="Nested"]');
  await nested.waitForEnabled({timeout:20_000});await nested.click();
  await agent.waitFor('ANSWER 2');
  await browser.waitUntil(async()=>(await view.getText()).includes('Chose Nested.'),{timeout:30_000});
  expect((await agent.log()).filter(row=>row.startsWith('ANSWER '))).toEqual(['ANSWER 2']);
  await agent.expectSubmitted(['first question','ask layout']);

  await sendFromView(agent,view,'permission request');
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
