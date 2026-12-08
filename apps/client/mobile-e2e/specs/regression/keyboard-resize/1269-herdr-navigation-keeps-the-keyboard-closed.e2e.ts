/**
 * #1269 #1352 Navigating between Herdr terminals reopened the soft keyboard (epic #1396, issue #1403, flow tracked on #1493).
 *
 * `e2e/terminal-navigation-keyboard.spec.ts` samples a mocked page for editable focus. Only the packaged app on a device shows
 * whether Android raises the keyboard again after the tab strip changes the Herdr terminal. The keyboard is opened and closed
 * first, so a terminal that took the focus back on navigation would bring it up again.
 */
import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import HerdrSessions from '../../../pageobjects/components/herdr-sessions.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import Terminal from '../../../pageobjects/terminal.page';
import {agentsFixture} from '../../../support/agents';
import {resetApp} from '../../../support/app';
import {keyboardShown, withKeyboardWindow} from '../../../support/softKeyboard';

/** Moves to a Herdr tab, waits until its terminal is drawn, and says whether the keyboard or an editable focus came back. */
async function navigateTo(tab: string, drawn: RegExp) {
  await HerdrSessions.focusTab(tab);
  await browser.waitUntil(async () => drawn.test(await Terminal.displayedRows()), {timeoutMsg: `The Herdr tab ${tab} was never drawn`});
  return {keyboard: await keyboardShown(), editable: await Terminal.inputFocused()};
}

describe('#1269 navigating between Herdr terminals', () => {
  withKeyboardWindow();
  before(async () => {
    await connectOwnedHost({kind: 'herdr-agents', label: 'navigation'});
    await SideMenu.openByEdgeSwipe();
    await SideMenu.openHerdrAgentIn(agentsFixture.codexTab);
    await SideMenu.openByEdgeSwipe();
    await SideMenu.close();
    await HerdrSessions.focusHistory();
    await browser.waitUntil(async () => (await Terminal.displayedRows()).includes('NEW512'), {timeout: 30_000, timeoutMsg: 'The owned history tail did not appear'});
  });
  after(resetApp);

  it('keeps the soft keyboard closed when the tab strip changes the terminal', async () => {
    await Terminal.tapDisplay();
    await browser.waitUntil(keyboardShown, {timeoutMsg: 'The soft keyboard did not open'});
    await Toolbar.press('Toggle keyboard');
    await browser.waitUntil(async () => !await keyboardShown(), {timeoutMsg: 'The soft keyboard did not close'});
    expect(await navigateTo(agentsFixture.codexTab, /\S/)).toEqual({keyboard: false, editable: false});
    expect(await navigateTo('OWNED_SCROLL', /NEW512/)).toEqual({keyboard: false, editable: false});
  });
});
