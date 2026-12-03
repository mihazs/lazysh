import {$, browser} from '@wdio/globals';
import Page from '../page';

class HerdrSessionsComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Multiplexer workspaces'); }
  async openHistory() { await this.tap(() => $('button.herdr-navigation-row:has(strong[title="OWNED_SCROLL"])'), 30_000); }

  async focusHistory() {
    await this.tap(() => $('.mux-chip[title="OWNED_SCROLL"]'), 30_000);
    await this.in(() => browser.waitUntil(async () => (await $('.mux-chip[title="OWNED_SCROLL"]').getAttribute('aria-current')) === 'true',
      {timeoutMsg: 'The owned Herdr history tab did not gain focus'}));
  }

}

export default new HerdrSessionsComponent();
