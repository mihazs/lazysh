import {expect,it} from 'vitest';
import {answerLayoutQuestion,sendFromView,startSeeded} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();

it('answers a question and approves a hook from the Agent view',async()=>{
  const {agent,view}=await startSeeded(fixture);
  await answerLayoutQuestion(agent,view);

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
