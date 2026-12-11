import {$, browser} from '@wdio/globals';
import Page from '../page';
import {adbFor, APP_PACKAGE} from '../../support/device';
import {deviceEvidence, hostKeyObservation, hostKeyProblems} from '../../support/hostKeyStage';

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
    let observed = hostKeyObservation(undefined);
    try {
      await browser.waitUntil(async () => {
        const current = hostKeyObservation(await browser.execute((problems) => {
          const shown = (node: Element | null) => !!node && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
          const form = document.querySelector('form .destination')?.closest('form') ?? null;
          const alert = form?.querySelector('[role="alert"]') ?? null;
          const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
          const problem = alert?.getAttribute('data-connection-problem');
          return {review: shown(document.querySelector('[data-testid="host-key-fingerprint"]')),
            form: shown(form) && shown(submit), error: shown(alert), disabled: submit?.disabled ?? false,
            terminal: shown(document.querySelector('.terminal-canvas')),
            problem: problems.find(reason => reason === problem) ?? 'unclassified'};
        }, [...hostKeyProblems]).catch(() => undefined));
        // A transient unavailable read is not a terminal result and must not erase the last positive sample.
        if (current.stage !== 'unavailable') observed = current;
        return current.stage === 'review' ? await this.fingerprint.isDisplayed().catch(() => false) : current.done;
      }, {timeout: 30_000, timeoutMsg: 'The host key review did not appear'});
      if (observed.stage === 'form-error') throw new Error(`The host key review did not appear: connection form reported ${observed.problem}`);
      return await this.fingerprint.getText();
    } catch (error) {
      const {adb, app, webviews} = await deviceEvidence(adbFor(process.env.ANDROID_SERIAL ?? ''), APP_PACKAGE).catch(() => ({adb: 'unknown', app: 'unknown', webviews: 'unknown'}));
      console.error(`Owned host-key review stage: ${observed.stage}; reason: ${observed.problem ?? 'none'}; device: ${adb}; app: ${app}; WebView sockets: ${webviews}`);
      throw error;
    }
  }); }
  async trustHostKey() { await this.tap(() => this.trust); }
}
export default new ConnectDialogComponent();
