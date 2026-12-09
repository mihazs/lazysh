import {$, browser} from '@wdio/globals';
import Page from '../page';

/** The sign-in tunnel banner a terminal session shows when its host starts a sign-in that waits on localhost. */
class AuthSignInBannerComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('section.auth-signin'); }
  private get headline() { return $('section.auth-signin .auth-signin-copy strong'); }
  private button(label: string) { return this.root.$(`button=${label}`); }

  /** Waits until the banner's headline matches `pattern` and returns the match. */
  async waitForHeadline(pattern: RegExp, timeout = 60_000) {
    let match: RegExpExecArray | null = null, last = '';
    await this.in(() => browser.waitUntil(async () => {
      last = await this.headline.isExisting() ? await this.headline.getText() : '';
      return (match = pattern.exec(last)) !== null;
    }, {timeout, timeoutMsg: `The sign-in banner never said ${pattern} (last: "${last}")`}));
    return match as unknown as RegExpExecArray;
  }

  allowOnce() { return this.tap(() => this.button('Allow once')); }
  deny() { return this.tap(() => this.button('Deny')); }
  dismiss() { return this.tap(() => this.button('Dismiss')); }
  /** True while no banner is shown. */
  gone() { return this.in(async () => !(await this.root.isExisting())); }
}
export default new AuthSignInBannerComponent();
