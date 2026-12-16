import {$, browser, expect} from '@wdio/globals';
import {resetApp, relaunchApp} from '../../../support/app';
import {inNative, inWebView} from '../../../support/contexts';
import {APP_PACKAGE} from '../../../support/device';

const theme = {v: 1, name: 'Owned restart test theme', mode: 'light', colors: {background: '#fafafa', foreground: '#121212'}};
const url = 'lazysh://theme?data=' + Buffer.from(JSON.stringify(theme)).toString('base64url');
const visibleTheme = () => browser.execute(() => document.documentElement.dataset.appTheme);
const waitForTheme = (expected: string) => browser.waitUntil(async () => await visibleTheme() === expected, {
  timeout: 15_000, timeoutMsg: `The rendered theme did not become ${expected}`,
});

describe('Android theme reset across a process restart', () => {
  before(resetApp);
  after(resetApp);

  it('keeps the reset theme through an immediate restart and a new link review', async () => {
    await inWebView(() => waitForTheme('forest'));
    await inNative(() => browser.execute('mobile: deepLink', {url, package: APP_PACKAGE}));
    await inWebView(async () => {
      await $('button=Review linked theme').click();
      await $('button=Apply linked theme').click();
      await waitForTheme('custom');
      await $('button[aria-label="Preferences"]').click();
      await $('button[data-settings-target="reset"]').click();
      await $('button=Reset preferences').click();
      await waitForTheme('forest');
    });
    await inNative(relaunchApp);
    await inWebView(() => waitForTheme('forest'));
    await inNative(() => browser.execute('mobile: deepLink', {url, package: APP_PACKAGE}));
    await inWebView(async () => {
      await expect($('button=Review linked theme')).toBeDisplayed();
      expect(await visibleTheme()).toBe('forest');
    });
  });
});
