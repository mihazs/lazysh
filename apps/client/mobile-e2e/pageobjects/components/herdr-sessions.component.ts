import {$, browser} from '@wdio/globals';
import Page from '../page';

class HerdrSessionsComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Multiplexer workspaces'); }
  async openHistory() { await this.tap(() => $('button.herdr-navigation-row:has(strong[title="OWNED_SCROLL"])'), 30_000); }

  async focusHistory() { await this.focusTab('OWNED_SCROLL'); }

  /** Taps the chip of a Herdr tab in the terminal's tab strip and waits until the app marks it as the current one. */
  async focusTab(title: string) {
    const chip = () => $(`.mux-chip[title="${title}"]`);
    await this.tap(chip, 30_000);
    await this.in(() => browser.waitUntil(async () => (await chip().getAttribute('aria-current')) === 'true',
      {timeoutMsg: `The Herdr tab ${title} did not gain focus`}));
  }

}

export default new HerdrSessionsComponent();
