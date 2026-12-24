import {expect} from '@wdio/globals';
import AgentView from '../../../pageobjects/components/agent-view.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import {resetApp} from '../../../support/app';
import {agentsFixture, connectAgentsHost} from '../../../support/agents';

describe('Workflow detail of an owned Claude agent', () => {
  before(connectAgentsHost);
  after(resetApp);

  it('opens from the Agent view with the run, its phase and its agent', async () => {
    await SideMenu.openByEdgeSwipe();
    await SideMenu.openHerdrAgentIn(agentsFixture.claudeTab);
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseAgentView();
    await AgentView.openWorkflow(agentsFixture.workflow);
    await AgentView.in(async () => {
      for (const text of ['Running', 'Plan', agentsFixture.workflowAgent, '1 agents', '3 tool calls'])
        await expect(AgentView.workflowDetail).toHaveText(expect.stringContaining(text));
    });
  });
});
