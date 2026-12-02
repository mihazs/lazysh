import {$, browser} from '@wdio/globals';
import Page from '../page';

class HerdrSessionsComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Multiplexer workspaces'); }
  get historyTab() { return $('//summary[contains(normalize-space(.), "OWNED_SCROLL")]'); }

  async list() { await this.tap(() => $('aria/List herdr sessions'), 30_000); }
  async attach() { await this.tap(() => $('aria/Attach herdr owned-guard'), 30_000); }
  async browse() { await this.tap(() => $('aria/Browse Herdr owned-guard'), 30_000); }

  async focusHistory() {
    await this.tap(() => $('//details[summary[contains(normalize-space(.), "OWNED_SCROLL")]]/div/button[starts-with(normalize-space(.), "Focus ")]'), 30_000);
    await this.in(() => browser.waitUntil(async () => (await this.historyTab.getText()).endsWith(' · focused'),
      {timeoutMsg: 'The owned Herdr history tab did not gain focus'}));
  }
}

export default new HerdrSessionsComponent();
