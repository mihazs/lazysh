/** #3730: a held terminal link with the real Android IME open offers and opens the opted-in host browser. */
import {createServer} from 'node:http';
import {$, browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Preferences from '../../../pageobjects/components/preferences.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inWebView} from '../../../support/contexts';
import {holdAt, screenBox, screenBoxGeometry} from '../../../support/gestures';
import {keyboardShown, keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';

const title = 'Owned Host Browser';
const path = '/owned-host-browser';
let visits = 0;
const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== path) { response.writeHead(404).end(); return; }
  visits++;
  response.writeHead(200, {'Content-Type': 'text/html'}).end(`<!doctype html><title>${title}</title><body style="background:green">${title}</body>`);
});

async function hostBrowserSetting(enabled: boolean) {
  await Preferences.open('Agents', 'agents');
  await inWebView(async () => {
    const setting = $('.host-browser-switch input[type=checkbox]');
    await setting.waitForClickable();
    if (await setting.isSelected() !== enabled) {
      await setting.click();
      await $('button=Save host browser setting').click();
      if (enabled) await $('button=Turn on host browser').click();
      await $('p=Host browser setting saved for new browser sessions.').waitForDisplayed();
    } else if (enabled) {
      await $('button=Review host browser access').click();
      await $('button=Allow on this device').click();
      await $('button=Review host browser access').waitForExist({reverse: true});
    }
  });
  await Preferences.close();
}

describe('#3730 the Android host browser link', () => {
  let host: string, url: string;
  withKeyboardWindow();
  before(async () => {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const endpoint = server.address();
    if (!endpoint || typeof endpoint === 'string') throw new Error('Owned HTTP server did not bind loopback');
    url = `http://127.0.0.1:${endpoint.port}${path}`;
    host = await connectOwnedHost({kind: 'herdr-agents', label: 'host-browser'});
    await hostBrowserSetting(true);
    await Terminal.tapScreen(host);
    await Terminal.run(`printf 'http://127.0.0.1:%s${path}\\n' ${endpoint.port}`);
    await browser.waitUntil(async () => (await Terminal.text(host)).split('\n').some(row => row.trim() === url));
  });
  after(async () => {
    try { await resetApp(); } finally {
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    }
  });

  it('keeps terminal layout and input focus when held, then opens the exact loopback page on the host', async () => {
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
    await hostBrowserSetting(false);
  });
});
