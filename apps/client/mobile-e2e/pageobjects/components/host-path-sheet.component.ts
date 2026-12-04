import {$, browser} from '@wdio/globals';
import Page from '../page';
import {inWebView} from '../../support/contexts';
import {screenBox, tapAt} from '../../support/gestures';

/** The sheet a host file path in the terminal output opens: the path, with View, Download and Copy path. */
class HostPathSheetComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('aria/Host file'); }
  get dismiss() { return $('aria/Dismiss file'); }

  async close() { await this.tap(() => this.dismiss); }

  /**
   * Where `text` is on the screen in device pixels: its row is found in xterm's own DOM and the browser measures the text itself
   * (a range over the characters), so no cell width is assumed. The point is the middle of the text, with slack either side.
   */
  private async locate(text: string) {
    const css = await inWebView(() => browser.execute((needle: string) => {
      const rows = Array.from(document.querySelectorAll('.xterm-rows > div'));
      const index = rows.findIndex(candidate => (candidate.textContent ?? '').includes(needle));
      const row = rows[index];
      if (!row) return null;
      const from = (row.textContent ?? '').indexOf(needle), to = from + needle.length, range = document.createRange();
      let seen = 0, started = false;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (!started && from < seen + length) { range.setStart(node, from - seen); started = true; }
        if (started && to <= seen + length) { range.setEnd(node, to - seen); break; }
        seen += length;
      }
      const box = range.getBoundingClientRect();
      const origin = row.getBoundingClientRect();
      return {index, x: box.left + box.width / 2 - origin.left, y: box.top + box.height / 2 - origin.top, scale: devicePixelRatio};
    }, text));
    if (!css) throw new Error(`"${text}" is not on the terminal screen`);
    const row = await screenBox(() => $(`.xterm-rows > div:nth-child(${css.index + 1})`));
    return {x: Math.round(row.x + css.x * css.scale), y: Math.round(row.y + css.y * css.scale)};
  }

  /** Taps `text` until the sheet opens: the terminal only offers a link once the pointer has reached it, and asks the host first. */
  async openByTapping(text: string) {
    await browser.waitUntil(async () => {
      await tapAt(await this.locate(text));
      return this.in(() => this.root.waitForDisplayed({timeout: 1500}).then(() => true, () => false));
    }, {timeout: 15_000, timeoutMsg: 'The host file sheet did not open'});
  }
}
export default new HostPathSheetComponent();
