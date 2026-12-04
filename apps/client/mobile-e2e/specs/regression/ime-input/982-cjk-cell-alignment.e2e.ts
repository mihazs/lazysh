import {$, browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inNative, inWebView} from '../../../support/contexts';
import {screenBox} from '../../../support/gestures';
import {usePhoneScreen} from '../../../support/screen';

describe('#982 Android WebView CJK cell alignment', () => {
  let name: string;
  before(async () => {
    await usePhoneScreen();
    name = await connectOwnedHost();
    await inWebView(async () => {
      const skip = await $('button=Skip');
      if (await skip.waitForDisplayed({timeout: 4000}).then(() => true, () => false)) {
        await skip.click();
        await skip.waitForDisplayed({reverse: true});
      }
    });
  });
  after(resetApp);

  it('renders mixed-width fallback glyphs in their terminal cells', async () => {
    // Print ASCII shell escapes so the Android keyboard need not enter CJK; the app keeps its default font fallback.
    await Terminal.run("printf '\\033[2J\\033[H\\n\\n\\033[31m\\346\\274\\242\\033[0m A  \\033[31m\\343\\201\\202\\033[0m B\\n'");
    await Terminal.textEventually(name, /漢 A  あ B/);
    await inWebView(async () => {
      const geometry = await browser.execute(() => {
        const rows = Array.from(document.querySelectorAll('.xterm-rows > div'));
        const index = rows.findIndex(row => row.textContent?.includes('漢 A  あ B'));
        const latin = Array.from(rows[index]?.querySelectorAll('span') ?? []).find(span => span.textContent === ' A  ');
        return {index, cellWidth: (latin?.getBoundingClientRect().width ?? 0) / 4,
          dpr: devicePixelRatio};
      });
      expect(geometry.index).toBeGreaterThanOrEqual(0);
      expect(geometry.cellWidth).toBeGreaterThan(0);
      const box = await screenBox(() => $(`.xterm-rows > div:nth-child(${geometry.index + 1})`));
      // ChromeDriver returns a WebView capture for element screenshots; the native screenshot captures the actual composed frame.
      const screenshot = await inNative(() => browser.takeScreenshot());
      const rendered = await browser.execute(async (png: string, width: number, row: {x: number; y: number; height: number}, ratio: number) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], {type: 'image/png'}));
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        const data = context.getImageData(0, 0, image.width, image.height).data;
        const cellPixels = width * ratio, leftEdge = Math.round(row.x);
        const top = Math.round(row.y), bottom = Math.round(row.y + row.height);
        const red = (x: number, y: number) => {
          const offset = (y * image.width + x) * 4;
          return data[offset] - data[offset + 1] > 60;
        };
        const light = (x: number, y: number) => {
          const offset = (y * image.width + x) * 4;
          const [r, g, b] = data.subarray(offset, offset + 3);
          return r > 120 && Math.abs(r - g) < 20 && Math.abs(g - b) < 20;
        };
        const cells = Array.from({length: 10}, (_, cell) => {
          const start = leftEdge + Math.round(cell * cellPixels);
          const end = leftEdge + Math.round((cell + 1) * cellPixels);
          let cjk = false, latin = false;
          for (let x = start; x < end; x++) for (let y = top; y < bottom; y++) {
            cjk ||= red(x, y);
            latin ||= light(x, y);
          }
          return {cjk, latin};
        });
        const glyph = (column: number) => {
          const left = leftEdge + Math.round(column * cellPixels), right = leftEdge + Math.round((column + 2) * cellPixels);
          let mask = '';
          for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) mask += red(x, y) ? '1' : '0';
          return mask;
        };
        return {cells, distinct: glyph(0) !== glyph(6)};
      }, screenshot, geometry.cellWidth, box, geometry.dpr);
      expect(rendered.cells).toEqual([
        {cjk: true, latin: false}, {cjk: true, latin: false}, {cjk: false, latin: false},
        {cjk: false, latin: true}, {cjk: false, latin: false}, {cjk: false, latin: false},
        {cjk: true, latin: false}, {cjk: true, latin: false}, {cjk: false, latin: false},
        {cjk: false, latin: true},
      ]);
      expect(rendered.distinct).toBe(true);
    });
  });
});
