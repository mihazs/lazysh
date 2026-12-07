import {reportingAgentCases} from './agentViewScenarios';
import {HerdrReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
reportingAgentCases('a reporting agent in a real guarded Herdr pane',()=>HerdrReportingAgent.start(fixture));

const managedBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
if(managedBinary)reportingAgentCases('a reporting agent in a real managed Herdr pane',()=>HerdrReportingAgent.start(fixture,managedBinary));
