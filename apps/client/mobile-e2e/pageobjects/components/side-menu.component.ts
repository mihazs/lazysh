import {$, browser} from '@wdio/globals';
import Page from '../page';
import {screenBox, screenSize, swipe} from '../../support/gestures';

/** The side menu: the full-screen page of the connected session, its Agents, Workspaces and Connections. Phone layout only. */
class SideMenuComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Hosts and connections'); }
  get session() { return $('aria/Session'); }
  get sections() { return $('aria/Workspace navigation'); }
  get agentsSection() { return $('aria/Agents navigation'); }
  get workspacesSection() { return $('aria/Workspaces'); }
  get connectionsSection() { return $('aria/Connections'); }
  /** The menu's own back arrow: a tool view such as Usage renders a second "Return to terminal" control behind the menu, so the lookup is scoped to the menu. */
  get returnToTerminal() { return this.root.$('aria/Return to terminal'); }
  get sessionManager() { return $('aria/Open session manager'); }
  get terminalView() { return $('[data-testid="session-view-terminal"]'); }
  get agentView() { return $('[data-testid="session-view-agent"]'); }
  get usageShortcut() { return $('aria/Open usage from navigation'); }
  endConnection(host: string) { return $(`aria/End ${host} connection`); }

  /**
   * The left-edge swipe a person starts a few pixels from the screen edge. The app ignores an edge swipe for a moment after typing
   * (the connect flow ends with one), so, as a person would, the swipe is repeated until the menu is in view.
   */
  async openByEdgeSwipe() {
    const {width, height} = await screenSize();
    // The terminal or Agent content, or the Usage view; another view (Files, Preferences) has no toolbar to hit, so the screen midpoint serves.
    const content = await screenBox(() => $('.terminal-pane[style*="display: flex"] .terminal-canvas, .agent-view:not([hidden]), .usage-view')).catch(() => undefined);
    // A view taller than the screen (Usage) is clipped to what is on the screen.
    const y = content ? (Math.max(content.y, 0) + Math.min(content.y + content.height, height)) / 2 : height / 2;
    await browser.waitUntil(async () => {
      await swipe({x: 2, y}, {x: width * 0.7, y});
      return this.in(() => this.root.waitForDisplayed({withinViewport: true, timeout: 1500}).then(() => true, () => false));
    }, {timeout: 20_000, timeoutMsg: 'The side menu did not open from the left-edge swipe'});
  }
  async showWorkspaces() { await this.tap(() => this.workspacesSection); }
  async showConnections() { await this.tap(() => this.connectionsSection); }
  async showWorkspaces() { await this.tap(() => this.workspacesSection); }
  async openSessionManager() { await this.tap(() => this.sessionManager); }
  async close() { await this.tap(() => this.returnToTerminal); }
  /** Choosing a view ends the visit: the menu closes over the view it chose. */
  async chooseTerminalView() { await this.tap(() => this.terminalView); }
  async chooseTool(name: 'Sessions' | 'Terminal') { await this.tap(() => $(`.mobile-session-views button[title="${name}"]`)); }
  async chooseAgentView() { await this.tap(() => this.agentView); }
  /** The Usage view of the menu header: it shows the status bar, which the terminal view hides on a phone window this short. */
  async openUsage() { await this.tap(() => this.usageShortcut); }
  async endConnectionOf(host: string) { await this.tap(() => this.endConnection(host)); }
  /** A tab of the Workspaces section, which is how a pane with no agent is reached. The terminal's tab strip renders a chip with the same label, so `button*=tab` finds two buttons: the lookup is scoped to the section's rows. */
  async openHerdrTab(tab: string) { await this.tap(() => this.workspacesSection); await this.tap(() => $(`//button[contains(@class,"herdr-navigation-row")][.//strong[@title="${tab}"]]`), 30_000); }
  /** Opens the pane of the agent whose tab has this label: each row names its agent and the tab it runs in, and Herdr reads its workspaces first, which can take a few seconds. */
  async openHerdrAgentIn(tab: string) { await this.tap(() => this.agentRow(tab), 30_000); }
  /** Once Herdr is attached the Workspaces section also renders a chip for the same tab, so `button*=tab` finds two buttons: the lookup is scoped to the agent rows. */
  private agentRow(tab: string) { return $(`//button[@data-testid="herdr-agent-row"][contains(., "${tab}")]`); }
}
export default new SideMenuComponent();
