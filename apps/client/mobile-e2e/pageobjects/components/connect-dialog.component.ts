import {$, browser} from '@wdio/globals';
import Page from '../page';
import {adbFor, APP_PACKAGE} from '../../support/device';
import {boundedHostKeyStage, deviceEvidence} from '../../support/hostKeyStage';

/** The Connect to <host> dialog and the first-use host key review that follows it. */
class ConnectDialogComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  // `aria/` is an XPath that ChromeDriver cannot evaluate from a scoped element, so these lookups start at the document; `$` is
  // strict and fails on an ambiguous name.
  get root() { return $('[role="dialog"]'); }
  get privateKeyMethod() { return $('aria/Private key'); }
  get identity() { return $('aria/Private key (OpenSSH or PEM)'); }
  get connect() { return $('aria/Connect'); }
  get remember() { return $('aria/Save credentials on this device after connecting'); }
  get fingerprint() { return $('[data-testid="host-key-fingerprint"]'); }
  get trust() { return $('aria/Trust key and connect'); }

  /** Pastes the identity from the clipboard, the way a user does, so no key is typed character by character. */
  async pasteIdentity(privateKey: string) {
    await this.tap(() => this.privateKeyMethod);
    await this.tap(() => this.identity);
    await this.in(async () => {
      await browser.setClipboard(Buffer.from(privateKey).toString('base64'), 'plaintext');
      await browser.pressKeyCode(279); // KEYCODE_PASTE
    });
  }
  async connectWithKey() { await this.closeKeyboard(); await this.tap(() => this.connect); }
  /** Signs in with the identity; a host whose key is already trusted connects here without the host key review. */
  async signIn(privateKey: string, remember = false) { await this.pasteIdentity(privateKey); if (remember) await this.tap(() => this.remember); await this.connectWithKey(); }
  // The review appears after the SSH handshake, which a loaded guest can take a while to finish.
  async shownFingerprint() { return this.in(async () => {
    try { await this.fingerprint.waitForDisplayed({timeout: 30_000, timeoutMsg: 'The host key review did not appear'}); }
    catch (error) {
      const stage = await boundedHostKeyStage(() => browser.execute(() => {
        const shown = (node: Element | null) => !!node && node.getClientRects().length > 0;
        const form = document.querySelector('form .destination')?.closest('form') ?? null;
        return {review: shown(document.querySelector('[data-testid="host-key-fingerprint"]')),
          form: shown(form), error: shown(form?.querySelector('[role="alert"]') ?? null),
          disabled: !!form?.querySelector('button[type="submit"]:disabled'), terminal: shown(document.querySelector('.terminal-canvas'))};
      }));
      const {adb, app, webviews} = await deviceEvidence(adbFor(process.env.ANDROID_SERIAL ?? ''), APP_PACKAGE).catch(() => ({adb: 'unknown', app: 'unknown', webviews: 'unknown'}));
      console.error(`Owned host-key review stage: ${stage}; device: ${adb}; app: ${app}; WebView sockets: ${webviews}`);
      throw error;
    }
    return this.fingerprint.getText();
  }); }
  async trustHostKey() { await this.tap(() => this.trust); }
}
export default new ConnectDialogComponent();
