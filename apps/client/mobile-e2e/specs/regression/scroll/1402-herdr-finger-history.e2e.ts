import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import HerdrSessions from '../../../pageobjects/components/herdr-sessions.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {agentsFixture} from '../../../support/agents';

/** The earliest numbered row visible to the reader, or the newest marker when it is alone. */
async function earliestVisibleRow() {
  const rows = await Terminal.displayedRows();
  return Math.min(...Array.from(rows.matchAll(/OLD([0-9]{3})/g), match => Number(match[1])), rows.includes('NEW512') ? 512 : Infinity);
}

async function settledHistoryRow(before = Infinity) {
  let previous = Infinity;
  await browser.waitUntil(async () => {
    const row = await earliestVisibleRow();
    // Wait for a redraw that remains visible across successive observations.
    const settled = row < before && row === previous;
    previous = row;
    return settled;
  }, {timeoutMsg: 'The terminal did not settle on an older owned Herdr history row'});
  return previous;
}

async function scrollOlder(before: number) {
  await Terminal.swipeTowardOlderRows();
  const older = await settledHistoryRow(before);
  await Terminal.in(async () => expect(Terminal.unavailable).not.toBeDisplayed());
  return older;
}

for (const kind of ['herdr-guarded', 'herdr-agents'] as const) {
  describe(`#1402 finger scrolling on ${kind === 'herdr-guarded' ? 'guarded' : 'stock'} Herdr`, () => {
    before(async () => {
      await connectOwnedHost({kind, label: kind});
      await SideMenu.openByEdgeSwipe();
      if (kind === 'herdr-guarded') {
        await SideMenu.chooseTool('Sessions');
        await HerdrSessions.list();
        await HerdrSessions.attach();
      } else {
        await SideMenu.openHerdrAgentIn(agentsFixture.codexTab);
      }
      await SideMenu.openByEdgeSwipe();
      await SideMenu.chooseTool('Sessions');
      await HerdrSessions.list();
      await HerdrSessions.browse();
      await HerdrSessions.focusHistory();
      await SideMenu.openByEdgeSwipe();
      await SideMenu.chooseTool('Terminal');
    });
    after(resetApp);

    it('reads older rows again after a pause and after a toolbar key', async () => {
      await Terminal.in(async () => expect(Terminal.display).toHaveText(expect.stringContaining('NEW512')));
      const older = await scrollOlder(await earliestVisibleRow());
      await scrollOlder(older);
      await Toolbar.tapKey('Arrow left');
      await scrollOlder(await settledHistoryRow());
    });
  });
}
