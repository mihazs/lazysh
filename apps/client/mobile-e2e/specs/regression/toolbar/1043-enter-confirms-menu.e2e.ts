import {browser, expect} from '@wdio/globals';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Toolbar from '../../../pageobjects/components/toolbar.component';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {readEndpoint} from '../../../support/hosts';

const menu = String.raw`
import os, sys, tty

tty.setraw(sys.stdin.fileno())
with open(os.path.expanduser("~/enter-menu.receipt"), "wb", buffering=0) as receipt:
    os.write(1, b"INITIAL_MENU\r\n> 1. Red\r\n  2. Blue\r\nEnter to select")
    received = b""
    while key := os.read(0, 1):
        receipt.write(key)
        received += key
        if received == b"\x1b[B":
            history = "".join(f"HISTORY_{index:03d}\r\n" for index in range(64)).encode()
            os.write(1, b"\r\nOLD_MENU\r\n  1. Red\r\n> 2. Blue\r\n" + history)
            os.write(1, b"LIVE_MENU\r\n  1. Red\r\n> 2. Blue\r\nEnter to select")
        elif key == b"\r":
            selected = b"CHOSE_BLUE" if received == b"\x1b[B\r" else b"CHOSE_RED"
            os.write(1, b"\r\n" + b"agent reply\r\n" * 64 + selected)
`;

describe('#1043 Android toolbar Enter on an agent-style menu', () => {
  let host: string, receipt: string;
  before(async () => {
    const {directory} = await readEndpoint();
    receipt = join(directory, 'enter-menu.receipt');
    await writeFile(join(directory, 'enter-menu.py'), menu, {mode: 0o600});
    host = await connectOwnedHost();
  });
  after(resetApp);

  it('selects the live option from a stale copy and follows the answer', async () => {
    await Terminal.tapScreen(host);
    await Terminal.run('python3 ~/enter-menu.py');
    await browser.waitUntil(async () => (await Terminal.displayedRows()).includes('INITIAL_MENU'),
      {timeoutMsg: 'The owned selection menu did not appear'});
    await Toolbar.tapKey('Arrow down');
    await browser.waitUntil(async () => (await Terminal.displayedRows()).includes('LIVE_MENU'),
      {timeoutMsg: 'The live owned selection menu did not appear'});

    // Swipe on the terminal as a reader does, and require a different rendered
    // frame before repeating the gesture.
    for (let step = 0; step < 8; step++) {
      const before = await Terminal.displayedRows();
      if (before.includes('OLD_MENU')) break;
      await Terminal.swipeTowardOlderRows();
      await browser.waitUntil(async () => await Terminal.displayedRows() !== before,
        {timeoutMsg: 'The terminal did not scroll into history'});
    }
    const scrolled = await Terminal.displayedRows();
    expect(scrolled).toContain('OLD_MENU');
    expect(scrolled).not.toContain('LIVE_MENU');
    const highlight = Buffer.from('\x1b[B');
    expect(await readFile(receipt)).toEqual(highlight);

    await Toolbar.tapKey('enter');
    await browser.waitUntil(async () => (await Terminal.displayedRows()).includes('CHOSE_BLUE'),
      {timeoutMsg: 'The stale menu remained visible instead of the owned selection result'});
    expect(await readFile(receipt)).toEqual(Buffer.concat([highlight, Buffer.from('\r')]));
    expect(await Terminal.displayedRows()).not.toContain('OLD_MENU');
  });
});
