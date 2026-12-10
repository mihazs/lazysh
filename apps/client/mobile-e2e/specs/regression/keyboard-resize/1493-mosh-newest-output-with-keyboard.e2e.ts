/** #1493 / #1403: a real Mosh screen must retain its newest line when the Android keyboard reduces the grid. */
import {$, browser, expect} from '@wdio/globals';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inWebView} from '../../../support/contexts';
import {screenBox} from '../../../support/gestures';
import {readEndpoint, runNonce} from '../../../support/hosts';
import {keyboardShown, keyboardTop, withKeyboardWindow} from '../../../support/softKeyboard';

/** The exact latest row, only when it is drawn entirely inside the clipped terminal canvas. */
async function visibleLatest(prefix: string) {
  let observed = '';
  await browser.waitUntil(async () => {
    observed = await inWebView(() => browser.execute((prefix: string) => {
      const pane = document.querySelector('.terminal-canvas')!.getBoundingClientRect();
      for (const row of document.querySelectorAll('.terminal-canvas .xterm-rows > div')) {
        const text = row.textContent?.trim() ?? '', bounds = row.getBoundingClientRect();
        if (text.startsWith(prefix + '_') && /^\d+$/.test(text.slice(prefix.length + 1)) &&
            bounds.top >= pane.top - 0.5 && bounds.bottom <= pane.bottom + 0.5) return text;
      }
      return '';
    }, prefix));
    return observed !== '';
  }, {timeout: 20_000, timeoutMsg: 'The newest Mosh output was not visible in the terminal canvas'});
  return observed;
}

describe('#1493 Mosh output through a keyboard resize', () => {
  let name: string;
  withKeyboardWindow();
  before(async () => { name = await connectOwnedHost({kind: 'mosh', label: 'mosh'}); });
  after(resetApp);

  it('keeps the newest output above the real keyboard and takes new input on the same Mosh shell', async () => {
    const endpoint = await readEndpoint('mosh');
    const latest = `MOSH_LATEST_${runNonce()}`, after = `MOSH_AFTER_${runNonce()}`;
    await Terminal.tapScreen(name);
    await browser.waitUntil(keyboardShown, {timeoutMsg: 'The Mosh keyboard did not open'});
    await Terminal.run(`seq 1 120; printf '${latest}_%s\\n' "$$"`);
    const marker = await visibleLatest(latest);

    await Toolbar.press('Toggle keyboard');
    await browser.waitUntil(async () => !await keyboardShown(), {timeoutMsg: 'The Mosh keyboard did not close'});
    expect(await visibleLatest(latest)).toBe(marker);
    const closedRows = (await Terminal.grid()).rows.length;

    await Terminal.tapScreen(name);
    await browser.waitUntil(async () => await keyboardShown() && (await Terminal.grid()).rows.length < closedRows,
      {timeoutMsg: 'The Mosh keyboard did not reduce the terminal grid'});
    expect(await visibleLatest(latest)).toBe(marker);
    const keyboard = await keyboardTop();
    expect(keyboard).not.toBeNull();
    const row = await screenBox(() => $(`//div[contains(@class,"xterm-rows")]/div[normalize-space(.)="${marker}"]`));
    expect(row.y + row.height).toBeLessThanOrEqual(keyboard! + 1);

    await Terminal.run(`printf '${after}_%s\\n' "$$"`);
    expect(await visibleLatest(after)).toBe(`${after}_${marker.slice(latest.length + 1)}`);
    // The fixture observes its Mosh bootstrap, not merely the saved transport preference.
    expect(await readFile(join(endpoint.directory, 'mosh-bootstraps'), 'utf8')).toBe('bootstrap\n');
  });
});
