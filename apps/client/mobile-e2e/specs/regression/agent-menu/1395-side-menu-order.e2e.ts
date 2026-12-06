import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import HostsList from '../../../pageobjects/components/hosts-list.component';
import NavigationTabs from '../../../pageobjects/components/navigation-tabs.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inWebView} from '../../../support/contexts';
import {keyboardShown} from '../../../support/keyboard';
import {keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';

/**
 * Back on the terminal with the menu shut and the keyboard down. Leaving the menu open or the keyboard raised reaches the next
 * test, and a raised real keyboard window outlives `resetApp` into the next spec file. The field is left as a user leaves it:
 * `browser.hideKeyboard()` would press Back.
 */
async function settle() {
  if (await SideMenu.in(() => SideMenu.root.isDisplayed({withinViewport: true}))) await SideMenu.close();
  await inWebView(() => browser.execute(() => (document.activeElement as HTMLElement | null)?.blur()));
  await browser.waitUntil(async () => !await keyboardShown(), {timeoutMsg: 'The soft keyboard did not close'});
}

describe('#1395 side menu order', () => {
  withKeyboardWindow();
  describe('without a connection', () => {
    it('lists Connections, Workspaces, Agents and opens on Connections', async () => {
      await HostsList.openMenu();
      expect(await NavigationTabs.order()).toEqual(['Connections', 'Workspaces', 'Agents']);
      expect(await NavigationTabs.current()).toBe('Connections');
    });
  });

  describe('in a connected session', () => {
    let name: string;
    before(async () => { await resetApp(); name = await connectOwnedHost(); });
    afterEach(settle);
    after(resetApp);

    it('lists Agents, Workspaces, Connections and opens on Agents', async () => {
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
      expect(await NavigationTabs.current()).toBe('Agents');
    });

    it('opens the side menu after the keyboard is hidden', async () => {
      await settle();
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
    });

    it('opens the side menu with a visible soft keyboard', async () => {
      await Terminal.tapScreen(name);
      await browser.waitUntil(async () => await keyboardShown() && await keyboardTop() !== null, {timeoutMsg: 'The soft keyboard window did not open'});
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
    });
  });
});
