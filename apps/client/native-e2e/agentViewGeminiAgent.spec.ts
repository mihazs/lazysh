import {reportingAgentCases} from './agentViewScenarios';
import {TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
// Gemini CLI's conversation is read from its session file, which its `BeforeAgent` report names.
reportingAgentCases('a Gemini-CLI-style agent in a real tmux pane',()=>TmuxReportingAgent.start(fixture,'gemini'),'gemini');
