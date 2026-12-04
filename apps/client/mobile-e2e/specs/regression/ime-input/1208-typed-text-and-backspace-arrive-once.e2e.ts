/**
 * #1208 #1213 Typing through a real keyboard lost characters or duplicated text, and Backspace and corrections failed after a
 * toolbar key (fixed in #1213; epic #1396, issue #1404).
 *
 * Where each behaviour is tested:
 *  - `e2e/terminal-swiftkey.spec.ts`, `NativeWorkspaceTest.kt` and `OwnedImeService.java` model SwiftKey's composition
 *    transactions (predictive words, gesture words, composing Backspace, erase-and-commit corrections). Real SwiftKey cannot be
 *    installed on Waydroid or the CI emulator, so that exact traffic stays at those layers.
 *  - This spec adds what only the device shows: text and keys travelling through the real Android input path and the real AOSP
 *    Latin IME into the WebView, and arriving at a host that prints the bytes it received (`cat -v`).
 * A correction is modelled the way an autocorrecting keyboard sends it: erase the word, then commit its replacement.
 */
import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Terminal from '../../../pageobjects/terminal.page';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import {resetApp} from '../../../support/app';
import {screenBox, swipe} from '../../../support/gestures';
import {pressKey, typeText} from '../../../support/keyboard';
import {usePhoneScreen} from '../../../support/screen';

async function recordInputFailure(action: 'escape' | 'scrolled-backspace') {
  const state = await Toolbar.in(() => browser.execute(() => {
    const toolbar = document.querySelector('.terminal-keys');
    const escape = Array.from(toolbar?.querySelectorAll('button') ?? []).find(button =>
      (button.getAttribute('aria-label') ?? button.textContent)?.trim() === 'esc');
    const box = escape?.getBoundingClientRect();
    const hit = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      editorFocused: document.activeElement?.getAttribute('aria-label') === 'Terminal input',
      toolbarPresent: !!toolbar,
      escapePresent: !!escape,
      escapeDisabled: escape?.disabled ?? null,
      escapeCenterHitsKey: !!hit && !!escape?.contains(hit),
      escapeCenterHitsToolbar: !!hit && !!toolbar?.contains(hit),
    };
  })).catch(() => null);
  console.info('Owned IME input failure', JSON.stringify({action, state}));
}

describe('#1208 #1213 typing and Backspace', () => {
  let name: string;
  before(async () => {
    await usePhoneScreen();
    name = await connectOwnedHost();
    // A touch screen only focuses a terminal's input on a tap or while a keyboard is carried over from the connect dialog (1 s).
    await Terminal.tapScreen(name);
    // History to scroll through later, printed before the host starts echoing raw bytes.
    await Terminal.run('i=0; while [ $i -lt 150 ]; do echo HISTORY_LINE_$i; i=$((i+1)); done');
    await Terminal.textEventually(name, /HISTORY_LINE_149/);
    await Terminal.startReceiver(name);
  });
  after(resetApp);

  it('delivers a word, a correction, a toolbar key and Backspace once each, in order', async () => {
    await typeText('ten ');
    for (let erased = 0; erased < 4; erased++) await pressKey('backspace');
    await typeText('tan ');
    try {
      await Toolbar.press('esc');
    } catch (error) {
      await recordInputFailure('escape');
      throw error;
    }
    await pressKey('backspace');
    await typeText('web');
    await Terminal.receivedExactly(name, 'ten ^?^?^?^?tan ^[^?web');
  });

  it('still erases a character with Backspace after the terminal history was scrolled', async () => {
    const before = await Terminal.received(name);
    const {x, y, width, height} = await screenBox(() => Terminal.screen(name));
    const middle = {x: x + width / 2, y: y + height / 2};
    await swipe({x: middle.x, y: middle.y - 300}, {x: middle.x, y: middle.y + 500}, 300);
    await pressKey('backspace');
    try {
      await browser.waitUntil(async () => (await Terminal.received(name)).endsWith('^?'), {timeoutMsg: 'Backspace after scrolling was not delivered'});
    } catch (error) {
      await recordInputFailure('scrolled-backspace');
      throw error;
    }
    expect((await Terminal.received(name)).length).toBe(before.length + 2);
  });
});
