import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import HostsList from '../../../pageobjects/components/hosts-list.component';
import NavigationTabs from '../../../pageobjects/components/navigation-tabs.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inNative} from '../../../support/contexts';
import {keyboardShown} from '../../../support/keyboard';
import {keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';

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
    after(resetApp);

    it('lists Agents, Workspaces, Connections and opens on Agents', async () => {
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
      expect(await NavigationTabs.current()).toBe('Agents');
    });

    it('opens the side menu after the keyboard is hidden', async () => {
      await SideMenu.close();
      if (await keyboardShown()) await inNative(() => browser.hideKeyboard());
      await browser.waitUntil(async () => !await keyboardShown(), {timeoutMsg: 'The soft keyboard did not close'});
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
    });

    it('opens the side menu with a visible soft keyboard', async () => {
      await SideMenu.close();
      await Terminal.tapScreen(name);
      await browser.waitUntil(async () => await keyboardShown() && await keyboardTop() !== null, {timeoutMsg: 'The soft keyboard window did not open'});
      await SideMenu.openByEdgeSwipe();
      expect(await NavigationTabs.order()).toEqual(['Agents', 'Workspaces', 'Connections']);
    });
  });
});
