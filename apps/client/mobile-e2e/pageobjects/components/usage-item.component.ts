import {$, browser} from '@wdio/globals';
import Page from '../page';

/** The usage item of the status bar: the AI account of the agent in the focused pane, with how much of it is used. */
class UsageItemComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Open AI account usage'); }
  /** Waits until the item names the account (the bar first shows a loading text while the host's report is read, and again on a pane change). */
  async waitForText(text: string) {
    let shown = '';
    await this.in(() => browser.waitUntil(async () => { shown = await this.root.getText().catch(() => ''); return shown.includes(text); },
      {timeout: 30_000, interval: 500, timeoutMsg: `The usage item did not show "${text}"; it showed "${shown}"`}));
  }
}
export default new UsageItemComponent();
