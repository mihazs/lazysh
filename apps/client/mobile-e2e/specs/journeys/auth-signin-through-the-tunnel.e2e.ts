import {readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../pageobjects/connect-owned-host';
import Banner from '../../pageobjects/components/auth-signin-banner.component';
import Terminal from '../../pageobjects/terminal.page';
import {resetApp, stopForeignApps} from '../../support/app';
import {inNative} from '../../support/contexts';
import {deviceListeners, installFakeCli, startFakeIdp, type FakeIdp} from '../../support/authSignin';
import {adbFor, APP_PACKAGE} from '../../support/device';
import {readEndpoint, runNonce} from '../../support/hosts';

// The whole sign-in of ADR 0004 on the device (#1515): a fake `aws sso login`-shaped CLI runs in the terminal of an owned SSH host,
// prints its authorize URL, and waits for the browser on a callback port. The app asks first (nothing listens on the device), the
// person allows it, taps the link, the device browser follows the identity provider's redirect to the device loopback, the tunnel
// carries it over SSH to the host, and the CLI finishes. Everything is owned and local: the provider is a loopback HTTP server that
// the guest reaches through `adb reverse`, and no credential or real account is involved. Not covered here: a host that denies
// forwarding (the engine's OpenSSH tests), Mosh (UDP cannot cross `adb reverse`, #1493), real aws and gcloud, and a physical phone.
describe('Sign-in through the tunnel with a fake identity provider', () => {
  const adb = adbFor(process.env.ANDROID_SERIAL ?? '');
  let idp: FakeIdp, cli: string, name: string, directory: string;
  // The device browser the link opened. Left alive, its WebView froze the CI emulator when the next spec started the app (#5219).
  const foreign = new Set<string>();
  const exists = (path: string) => stat(path).then(() => true, () => false);
  /** Types the fake CLI's command in the host shell, as a person would, and returns the file it writes when it finishes. */
  async function startSignIn(label: string, seconds: number) {
    const result = join(directory, `${label}-${runNonce()}.json`);
    await Terminal.tapScreen(name);
    await Terminal.run(`python3 ${cli} web ${idp.url} ${result} ${seconds} ${idp.browserUrl}`);
    return result;
  }

  before(async () => {
    ({directory} = await readEndpoint());
    idp = await startFakeIdp(adb);
    try {
      cli = await installFakeCli(directory);
      name = await connectOwnedHost();
    } catch (error) { await idp.stop(); throw error; }
  });
  after(async () => {
    try { await stopForeignApps(foreign); } finally {
      try { await resetApp(); } finally { await idp.stop(); }
    }
  });

  it('tunnels nothing when the sign-in is denied, and the CLI gives up on its own', async () => {
    const result = await startSignIn('denied', 20);
    const [, port] = await Banner.waitForHeadline(/(?:needs|waiting for) localhost:(\d+)/);
    expect((await deviceListeners(adb)).has(Number(port))).toBe(false);
    await Banner.deny();
    await browser.waitUntil(async () => /Timed out waiting for the browser/.test(await Terminal.text(name)), {timeout: 60_000, timeoutMsg: 'The fake CLI never gave up waiting'});
    expect((await deviceListeners(adb)).has(Number(port))).toBe(false);
    expect(await Banner.gone()).toBe(true);
    expect(await exists(result)).toBe(false);
  });

  it('asks first, tunnels the callback to the host when allowed, finishes the CLI and closes the listener', async () => {
    const result = await startSignIn('allowed', 90);
    const [, port] = await Banner.waitForHeadline(/(?:needs|waiting for) localhost:(\d+)/);
    // Consent first: until Allow once is tapped nothing listens on the device.
    expect((await deviceListeners(adb)).has(Number(port))).toBe(false);
    await Banner.allowOnce();
    await Banner.waitForHeadline(new RegExp(`Tunnel ready on localhost:${port}`));
    expect((await deviceListeners(adb)).has(Number(port))).toBe(true);

    // The link is the one the CLI printed (its first terminal row holds the provider's authorize path, the typed command does not).
    await Terminal.tapLinkRow('/authorize?');
    try {
      await browser.waitUntil(() => exists(result), {timeout: 60_000, interval: 500, timeoutMsg: 'The fake CLI never finished: the browser did not reach it through the tunnel'});
    } finally {
      const opened = await inNative(() => browser.getCurrentPackage());
      if (opened !== APP_PACKAGE) foreign.add(opened);
    }
    const done = JSON.parse(await readFile(result, 'utf8')) as {access_token: string; redirect_uri: string};
    expect(done.access_token).toMatch(/^TOKEN-/);
    // The redirect URI at the token endpoint is the unchanged one: the device listened on the same port number as the host's server.
    expect(done.redirect_uri).toBe(`http://127.0.0.1:${port}/oauth/callback`);

    // Back closes the browser tab. Activating lazysh only brings its task, with the tab still on top, forward.
    await inNative(() => browser.back());
    await Banner.waitForHeadline(/Sign-in finished on .*The tunnel on localhost:\d+ is closed/);
    await Terminal.textEventually(name, /Login complete/);
    await browser.waitUntil(async () => !(await deviceListeners(adb)).has(Number(port)), {timeoutMsg: `The tunnel listener on port ${port} was not closed`});
  });
});
