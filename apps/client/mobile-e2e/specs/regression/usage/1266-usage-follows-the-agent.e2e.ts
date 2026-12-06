import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import UsageItem from '../../../pageobjects/components/usage-item.component';
import {resetApp} from '../../../support/app';
import {agentsFixture} from '../../../support/agents';

// The host reports Claude at 100 %, Codex at 35 % and GitHub Copilot at 7 % as its default, so each line below names the account the
// bar chose, not one it happened to start on.
// A phone window under 700 CSS px tall (the emulator's) hides the status bar in the terminal view, so the item is read in the Usage view,
// which keeps the focused pane.
const shows = async (text: string) => { await SideMenu.openByEdgeSwipe(); await SideMenu.openUsage(); await UsageItem.waitForText(text); };
// The menu refuses a pane while a tool view such as Usage is open ("The selected connection or destination changed"), so the terminal view
// comes first; choosing the pane then keeps it, and `shows` opens the menu again.
const choose = async (pick: () => Promise<void>) => { await SideMenu.openByEdgeSwipe(); await SideMenu.close(); await SideMenu.openByEdgeSwipe(); await pick(); };

describe('#1266 the usage item follows the agent in the focused pane', () => {
  before(async () => {
    await connectOwnedHost({kind: 'herdr-agents', label: 'usage'});
    // The session is a plain SSH shell until a Herdr agent is chosen from the side menu, which attaches the app to the Herdr server.
    await SideMenu.openByEdgeSwipe();
    await SideMenu.openHerdrAgentIn(agentsFixture.codexTab);
  });
  after(resetApp);

  it('shows the account of the agent in the focused pane, follows the focus, and falls back to the default for a pane with no agent', async () => {
    await shows('Codex 35% used');
    await choose(() => SideMenu.openHerdrAgentIn(agentsFixture.claudeTab));
    await shows('Claude 100% used');
    await choose(() => SideMenu.openHerdrTab(agentsFixture.shellTab));
    await shows('GitHub Copilot 7% used');
  });
});
