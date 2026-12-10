import {it} from 'vitest';
import {answerLayoutQuestion,openWithFirstPrompt,reportingAgentCases} from './agentViewScenarios';
import {HerdrReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
reportingAgentCases('a reporting agent in a real guarded Herdr pane',()=>HerdrReportingAgent.start(fixture));

const managedBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
if(managedBinary)reportingAgentCases('a reporting agent in a real managed Herdr pane',()=>HerdrReportingAgent.start(fixture,managedBinary));

it('answers a question once from the Agent view on a real guarded Herdr pane',async()=>{
  const agent=await HerdrReportingAgent.start(fixture,undefined,true);
  const view=await openWithFirstPrompt(agent);
  agent.gui.stage='owned Herdr question from the Agent view';
  await answerLayoutQuestion(agent,view);
},180_000);
