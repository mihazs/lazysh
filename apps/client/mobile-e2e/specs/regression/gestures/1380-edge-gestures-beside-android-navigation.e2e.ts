import {$, browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import {launchApp, resetApp, relaunchApp, markGestureTourSeen, showActionBar} from '../../../support/app';
import {inWebView} from '../../../support/contexts';
import {screenBox, tapAt} from '../../../support/gestures';
import {
  appSwipe, devicePixelRatio, foregroundPackage, isGestural, OVERLAYS, readAppInsets, readSystemZones, systemBack, useNavigation,
} from '../../../support/navigation';

const APP = 'app.lazysh.client';
const bottom = () => $('.bottom-menu[data-open="true"]');
const sideShown = () => SideMenu.in(() => SideMenu.root.waitForDisplayed({withinViewport: true, timeout: 1500}).then(() => true, () => false));
const bottomShown = () => inWebView(() => bottom().waitForDisplayed({withinViewport: true, timeout: 1500}).then(() => true, () => false));
const actionButton = (name: string) => $(`.gesture-action-chrome button[aria-label="${name}"]`);
/** A real finger tap, so the system gets the first say about the point, as it does for a person. Low on the button, inside the Home strip. */
const tapAction = async (name: string) => {
  await inWebView(() => actionButton(name).waitForDisplayed());
  const box = await screenBox(() => actionButton(name));
  await tapAt({x: box.x + box.width / 2, y: box.y + box.height * 0.75});
};

for (const overlay of OVERLAYS) describe(`#1380 @emulator-only edge navigation beside ${overlay}`, () => {
  before(async function () {
    if (!await useNavigation(overlay)) this.skip();
    await markGestureTourSeen();
    await connectOwnedHost({label: `nav-${overlay}`});
  });
  after(resetApp);
  afterEach(async () => {
    await launchApp();
    if (await sideShown()) await SideMenu.close();
    if (await bottomShown()) await inWebView(() => $('aria/Close bottom menu').click());
  });

  it('reports the actual system Back zones and keeps the persistent gesture lines hidden', async () => {
    const zones = await readSystemZones(), app = await readAppInsets(), ratio = await devicePixelRatio();
    expect(app.navigation).toBe(isGestural(overlay) ? 'gesture' : 'buttons');
    if (isGestural(overlay)) { expect(zones.left).toBeGreaterThan(0); expect(zones.right).toBeGreaterThan(0); }
    else expect(zones.left + zones.right).toBe(0);
    expect(Math.abs(app.left * ratio - zones.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(app.right * ratio - zones.right)).toBeLessThanOrEqual(1);
    await inWebView(() => expect($('.gesture-handle')).not.toExist());
  });

  it('opens the side menu from the app band and system Back closes it in the app', async () => {
    await browser.waitUntil(async () => { await appSwipe('left', overlay); return sideShown(); },
      {timeout: 20_000, timeoutMsg: 'The side menu did not open from the app gesture band'});
    await systemBack(overlay);
    await SideMenu.in(() => expect(SideMenu.root).not.toBeDisplayedInViewport());
    expect(await foregroundPackage()).toBe(APP);
  });

  it('opens the bottom menu above the Home zone and system Back closes it in the app', async () => {
    await browser.waitUntil(async () => { await appSwipe('bottom', overlay); return bottomShown(); },
      {timeout: 20_000, timeoutMsg: 'The bottom menu did not open from the app gesture band'});
    await systemBack(overlay);
    await inWebView(() => expect(bottom()).not.toExist());
    expect(await foregroundPackage()).toBe(APP);
  });

  it('offers single taps for the side menu, Agent view and bottom menu clear of the system zones', async () => {
    await showActionBar();
    const app = await readAppInsets();
    for (const name of ['Open hosts', 'Agent', 'Open bottom menu']) await inWebView(async () => {
      await actionButton(name).waitForDisplayed();
      const box = await browser.execute(node => {
        const {left, right, bottom, width, height} = (node as unknown as HTMLElement).getBoundingClientRect();
        return {left, width, height, fromRight: window.innerWidth - right, fromBottom: window.innerHeight - bottom};
      }, await actionButton(name));
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.left).toBeGreaterThanOrEqual(app.left);
      expect(box.fromRight).toBeGreaterThanOrEqual(app.right);
      // The bar is the window's last row and reaches into the Home strip on purpose: Home takes swipes there, not taps, which
      // the low taps below prove. innerHeight is a whole number while the layout is not, hence the one pixel.
      expect(box.fromBottom).toBeGreaterThanOrEqual(-1);
    });

    await tapAction('Open hosts');
    expect(await sideShown()).toBe(true);
    await SideMenu.close();
    await tapAction('Open bottom menu');
    expect(await bottomShown()).toBe(true);
    await systemBack(overlay);
    await inWebView(() => expect(bottom()).not.toExist());
    await tapAction('Agent');
    await inWebView(() => actionButton('Terminal').waitForDisplayed());
    await tapAction('Terminal');
    await inWebView(() => actionButton('Agent').waitForDisplayed());
  });

  it('system Back at rest does not open the app menu', async () => {
    await systemBack(overlay);
    await browser.waitUntil(async () => await foregroundPackage() !== APP, {timeout: 10_000, timeoutMsg: 'Back at rest did not leave the app'});
    await relaunchApp();
    await SideMenu.in(() => expect(SideMenu.root).not.toBeDisplayedInViewport());
  });
});
