import {reportingAgentCases} from './agentViewScenarios';
import {TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
// Grok Build's conversation is read from its `updates.jsonl`, which its `UserPromptSubmit` report names.
reportingAgentCases('a Grok-Build-style agent in a real tmux pane',()=>TmuxReportingAgent.start(fixture,'grok'),'grok');
