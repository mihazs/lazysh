/**
 * #1198 #1178 #1096 The soft keyboard hid the bottom of the terminal (epic #1396, issue #1403).
 *
 * Playwright resizes the viewport to stand in for the keyboard (`e2e/soft-keyboard.spec.ts`, `terminal-fills-pane.spec.ts`); only
 * the packaged app on a device raises the real keyboard window and has the WebView resize around it. The physical bounds come
 * from the WebView's own boxes (unrounded CSS pixels scaled by the device density) and from the keyboard window's rectangle.
 *
 * Not covered here, tracked on #1493: the Mosh screen keeping its newest output (UDP, which `adb reverse` cannot carry).
 * Navigating between Herdr terminals with the keyboard closed is `1269-herdr-navigation-keeps-the-keyboard-closed.e2e.ts`.
 */
import {$, browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Terminal from '../../../pageobjects/terminal.page';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import {resetApp} from '../../../support/app';
import {screenBox, screenBoxGeometry} from '../../../support/gestures';
import {keyboardShown, keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';

/** Device pixels. The WebView's native bounds are whole pixels and reach up to three pixels under the keyboard window's top edge; the half pixel absorbs the unrounded CSS scaling (a run measured 1022.00005 against 1019 + 3). */
const EDGE = 3.5;
const bottomOf = ({y, height}: {y: number; height: number}) => y + height;

describe('#1198 the soft keyboard and the terminal', () => {
  let name: string;
  withKeyboardWindow();
  before(async () => { name = await connectOwnedHost(); });
  after(resetApp);

  it('leaves the last terminal row and the toolbar above the keyboard when it is open', async () => {
    await Terminal.tapScreen(name);
    await browser.waitUntil(async () => await keyboardShown() && await keyboardTop() !== null, {timeoutMsg: 'The soft keyboard did not open'});
    // Read the keyboard again with each toolbar sample as the page resizes around it.
    const observe = async () => {
      const toolbar = await screenBoxGeometry(() => Toolbar.root);
      return {toolbar, keyboardTop: await keyboardTop()};
    };
    let geometry = await observe();
    await browser.waitUntil(async () => {
      geometry = await observe();
      return geometry.keyboardTop !== null && bottomOf(geometry.toolbar.screen) <= geometry.keyboardTop + EDGE;
    }, {timeoutMsg: 'The toolbar stayed under the keyboard'})
      .catch(error => { throw new Error(`Keyboard geometry: ${JSON.stringify(geometry)}`, {cause: error}); });
    const top = geometry.keyboardTop!;
    console.info(`#1198 keyboard geometry: ${JSON.stringify(geometry)}`);
    const lastRow = await screenBox(() => $('.xterm-rows > div:last-child'));
    const grid = await screenBox(() => $('.xterm-screen'));
    const toolbar = geometry.toolbar.screen;
    expect(bottomOf(lastRow)).toBeLessThanOrEqual(top);
    expect(bottomOf(toolbar)).toBeLessThanOrEqual(top + EDGE);
    expect(bottomOf(lastRow)).toBeLessThanOrEqual(toolbar.y + 0.5);
    expect(bottomOf(grid)).toBeLessThanOrEqual(top);
  });
});
