/** #3730: a held terminal link with the real Android IME open offers and opens the opted-in host browser. */
import {createServer} from 'node:http';
import {$, browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Preferences from '../../../pageobjects/components/preferences.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp, stopForeignApps} from '../../../support/app';
import {inNative, inWebView} from '../../../support/contexts';
import {adbFor, APP_PACKAGE} from '../../../support/device';
import {holdAt, screenBox, screenBoxGeometry} from '../../../support/gestures';
import {keyboardShown, keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';
import {reversePort} from '../../../support/webdav';

const title = 'Owned Host Browser';
const path = '/owned-host-browser';
const devicePath = '/owned-device-browser';
let visits = 0;
const androidVisits = new Set<string>();
const server = createServer((request, response) => {
  if (request.method !== 'GET' || (request.url !== path && request.url !== devicePath)) { response.writeHead(404).end(); return; }
  if (request.url === path) visits++;
  if (request.headers['user-agent']?.includes('Android')) androidVisits.add(request.url);
  response.writeHead(200, {'Content-Type': 'text/html'}).end(`<!doctype html><title>${title}</title><body style="background:green">${title}</body>`);
});

async function enableHostBrowser() {
  await Preferences.open('Agents', 'agents');
  await inWebView(async () => {
    const setting = $('.host-browser-switch input[type=checkbox]');
    await setting.waitForClickable();
    if (!await setting.isSelected()) {
      await setting.click();
      await $('button=Save host browser setting').click();
      await $('button=Turn on host browser').click();
      await $('p=Host browser setting saved for new browser sessions.').waitForDisplayed();
    } else {
      await $('button=Review host browser access').click();
      await $('button=Allow on this device').click();
      await $('button=Review host browser access').waitForExist({reverse: true});
    }
  });
  await Preferences.close();
}

describe('#3730 the Android host browser link', () => {
  let host: string, url: string, removeReverse: (() => Promise<void>) | undefined;
  // Every package that took the screen from the app (the system browser, or a chooser): the next spec must not meet it.
  const foreign = new Set<string>();
  withKeyboardWindow();
  before(async () => {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const endpoint = server.address();
    if (!endpoint || typeof endpoint === 'string') throw new Error('Owned HTTP server did not bind loopback');
    removeReverse = await reversePort(adbFor(process.env.ANDROID_SERIAL ?? ''), endpoint.port);
    url = `http://127.0.0.1:${endpoint.port}${path}`;
    host = await connectOwnedHost({kind: 'herdr-agents', label: 'host-browser'});
    await enableHostBrowser();
    await Terminal.tapScreen(host);
    await Terminal.run(`printf 'http://127.0.0.1:%s${path}\\n' ${endpoint.port}`);
    await browser.waitUntil(async () => (await Terminal.text(host)).split('\n').some(row => row.trim() === url));
  });
  after(async () => {
    // Each step runs even when the one before failed: stop the browser, bring the app back with its WebView, drop the reverse, close the server.
    try { await stopForeignApps(foreign); } finally {
      try { await resetApp(); } finally {
        try { await removeReverse?.(); } finally {
          await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
        }
      }
    }
  });

  it('keeps terminal input focused on hold and opens pages on the host and on Android', async () => {
    await browser.waitUntil(async () => await keyboardShown() && await keyboardTop() !== null && await Terminal.inputFocused());
    const before = (await Terminal.grid()).grid;
    const row = await screenBox(() => $(`//*[contains(@class,"xterm-rows")]/div[normalize-space(.)="${url}"]`));
    await holdAt({x: Math.round(row.x + 35), y: Math.round(row.y + row.height / 2)}, 700);
    await inWebView(async () => {
      const menu = $('.terminal-link-menu[data-sheet]');
      await menu.waitForDisplayed();
      expect(await menu.$('.terminal-link-url').getText()).toBe(url);
      expect(await menu.$$('[role=menuitem]').map(button => button.getText())).toEqual(['Copy', 'Open', 'Open on host']);
    });
    expect(await Terminal.inputFocused()).toBe(true);
    await browser.waitUntil(async () => await keyboardShown() && await keyboardTop() !== null && (await Terminal.grid()).grid.bottom === before.bottom,
      {timeout: 3_000, timeoutMsg: 'Held link did not retain the open keyboard layout'});
    expect((await Terminal.grid()).grid).toEqual(before);
    const {screen: menu, native, css} = await screenBoxGeometry(() => $('.terminal-link-menu[data-sheet]'));
    const imeTop = await keyboardTop();
    if (imeTop === null) throw new Error('Android keyboard closed on held link');
    expect(native.y + native.height).toBeLessThanOrEqual(imeTop + 1);
    // The CSS projection can round one CSS pixel past the native WebView's clipped bottom.
    expect(Math.round(menu.y + menu.height)).toBeLessThanOrEqual(imeTop + Math.ceil(css.ratio));
    expect(visits).toBe(0);
    await inWebView(async () => {
      await $('button=Open on host').click();
      const panel = $('.host-browser:not([hidden])');
      await panel.waitForDisplayed();
      await browser.waitUntil(async () => {
        const page = panel.$('.host-browser-page');
        if (!await page.isExisting()) return false;
        const values = await page.$$('dd').map(value => value.getText());
        return values.length === 2 && values[0] === title && values[1] === url;
      }, {timeout: 30_000, timeoutMsg: 'Host browser did not load the owned page'});
      await panel.$('canvas:not([hidden])').waitForDisplayed({timeout: 30_000});
    });
    expect(visits).toBeGreaterThan(0);

    const openOnDevice = () => $('button[aria-label="Open on this device"]');
    await inWebView(async () => {
      await openOnDevice().click();
      const preview = $('iframe.preview-frame');
      await preview.waitForDisplayed();
      const src = await preview.getAttribute('src');
      expect(src && new URL(src).pathname).toBe(path);
      await browser.waitUntil(() => androidVisits.has(path), {timeoutMsg: 'The Android Preview did not request the host loopback page'});
      await $('button=Back').click();
    });

    // #1998: use a different hostname to exercise the device opener while both browsers can reach the owned server.
    const external = new URL(devicePath, url);
    external.hostname = 'device.localhost';
    await inWebView(async () => {
      await $('.host-browser-address').setValue(external.href);
      await browser.keys('Enter');
      await expect($('.host-browser-page')).toHaveText(expect.stringContaining(external.href));
      await openOnDevice().click();
      const confirm = $('[role=alertdialog]');
      await expect(confirm).toHaveText(expect.stringContaining('Open device.localhost on this device?'));
      expect(androidVisits.has(devicePath)).toBe(false);
      await confirm.$('button=Open').click();
    });
    await inNative(async () => {
      try {
        await browser.waitUntil(async () => androidVisits.has(devicePath) && await browser.getCurrentPackage() !== APP_PACKAGE,
          {timeout: 30_000, timeoutMsg: 'The Android browser did not request the confirmed page'});
      } finally {
        const opened = await browser.getCurrentPackage();
        if (opened !== APP_PACKAGE) foreign.add(opened);
      }
      await browser.back();
      await browser.waitUntil(async () => await browser.getCurrentPackage() === APP_PACKAGE);
    });
  });
});
