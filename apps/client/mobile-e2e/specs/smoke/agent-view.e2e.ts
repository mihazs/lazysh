import {expect} from '@wdio/globals';
import AgentView from '../../pageobjects/components/agent-view.component';
import SideMenu from '../../pageobjects/components/side-menu.component';
import {resetApp} from '../../support/app';
import {agentsFixture, connectAgentsHost, waitForReceived} from '../../support/agents';
import {runNonce} from '../../support/hosts';

describe('Agent view of an owned Herdr host', () => {
  // The Codex agent the fixture reported, with its conversation, opens in its own pane, the one the Agent view follows.
  before(connectAgentsHost);
  after(resetApp);

  it('opens from the side menu on the conversation of the agent in the focused pane, sends a line to it, and the Terminal view brings the terminal back', async () => {
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseAgentView();
    await AgentView.in(async () => {
      await expect(AgentView.root).toBeDisplayed();
      await expect(AgentView.root).toHaveText(expect.stringContaining(agentsFixture.reply));
      await expect(AgentView.draft).toBeDisplayed();
    });
    const prompt = `smoke ${runNonce()}`;
    await AgentView.write(prompt);
    await AgentView.submit();
    await waitForReceived('receiver', `${prompt}\r`);
    await AgentView.in(() => expect(AgentView.draft).toHaveValue(''));
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseTerminalView();
    await AgentView.in(() => expect(AgentView.root).not.toBeDisplayed());
  });
});
