import {$, browser, expect} from '@wdio/globals';
import {readFileSync} from 'node:fs';
import Preferences from '../../../pageobjects/components/preferences.component';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import Terminal from '../../../pageobjects/terminal.page';
import {resetApp} from '../../../support/app';
import {inNative, inWebView} from '../../../support/contexts';
import {screenBox} from '../../../support/gestures';
import {usePhoneScreen} from '../../../support/screen';

type PixelRow = {x: number; y: number; height: number; cells: number; glyphs: number[]};

/** Read the actual composed Android frame, not a WebView element screenshot. */
async function pixelRows(png: string, cellPixels: number, rows: PixelRow[]) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], {type: 'image/png'}));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, image.width, image.height).data;
  const red = (x: number, y: number) => {
    const offset = (y * image.width + x) * 4;
    return data[offset] - data[offset + 1] > 60;
  };
  const light = (x: number, y: number) => {
    const offset = (y * image.width + x) * 4;
    const [r, g, b] = data.subarray(offset, offset + 3);
    return r > 120 && Math.abs(r - g) < 20 && Math.abs(g - b) < 20;
  };
  return rows.map(row => {
    const left = Math.round(row.x), top = Math.round(row.y), bottom = Math.round(row.y + row.height);
    const columns = Array.from({length: Math.round(row.cells * cellPixels)}, (_, column) => {
      let cjk = false, latin = false;
      for (let y = top; y < bottom; y++) {
        cjk ||= red(left + column, y);
        latin ||= light(left + column, y);
      }
      return {cjk, latin};
    });
    const cells = Array.from({length: row.cells}, (_, cell) => {
      const span = columns.slice(Math.round(cell * cellPixels), Math.round((cell + 1) * cellPixels));
      return {cjk: span.some(pixel => pixel.cjk), latin: span.some(pixel => pixel.latin)};
    });
    const boxes: {start: number; width: number}[] = [];
    columns.forEach((pixel, x) => {
      if (!pixel.cjk) return;
      if (columns[x - 1]?.cjk) boxes[boxes.length - 1].width++;
      else boxes.push({start: x, width: 1});
    });
    const masks = row.glyphs.map(column => {
      let mask = '';
      for (let y = top; y < bottom; y++)
        for (let x = left + Math.round(column * cellPixels); x < left + Math.round((column + 2) * cellPixels); x++)
          mask += red(x, y) ? '1' : '0';
      return mask;
    });
    return {cells, boxes, masks};
  });
}

const fixture = (name: string) => readFileSync(new URL(`../../../../e2e/fixtures/${name}`, import.meta.url)).toString('base64');
const redText = (text: string) => `\\033[31m${Array.from(Buffer.from(text), byte => `\\${byte.toString(8).padStart(3, '0')}`).join('')}\\033[0m`;

/** Feed the file input of the real preferences page, which imports and selects through its font store. */
async function selectFixtureFonts() {
  await Preferences.open('Appearance','appearance');
  await inWebView(async () => {
    await $('summary=Imported fonts').click();
    for (const [label, name] of [['Imported terminal font', 'LiberationMono-Regular.ttf'], ['Imported CJK fallback', 'CellBoxCjk.ttf']]) {
      await browser.execute((name: string, base64: string) => {
        const input = document.querySelector<HTMLInputElement>('input[accept*=".ttf"]')!;
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, {type: 'font/ttf'}));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', {bubbles: true}));
      }, name, fixture(name));
      const selector = await $(`//label[normalize-space(text())="${label}"]/select`);
      await browser.waitUntil(async () => await selector.isEnabled() && (await selector.getText()).includes(name),
        {timeout: 20_000, timeoutMsg: `The font store did not import ${name}`});
      await selector.selectByVisibleText(name);
      await browser.waitUntil(async () => await selector.isEnabled() && (await selector.getValue()) !== '',
        {timeout: 20_000, timeoutMsg: `The font store did not select ${name}`});
    }
  });
  await Preferences.close();
}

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
      const [rendered] = await browser.execute(pixelRows, screenshot, geometry.cellWidth * geometry.dpr,
        [{...box, cells: 10, glyphs: [0, 6]}]);
      expect(rendered.cells).toEqual([
        {cjk: true, latin: false}, {cjk: true, latin: false}, {cjk: false, latin: false},
        {cjk: false, latin: true}, {cjk: false, latin: false}, {cjk: false, latin: false},
        {cjk: true, latin: false}, {cjk: true, latin: false}, {cjk: false, latin: false},
        {cjk: false, latin: true},
      ]);
      expect(rendered.masks[0]).not.toBe(rendered.masks[1]);
    });
  });

  it('draws the selected box fallback in every mixed row and wraps a wide glyph from the last column', async () => {
    await selectFixtureFonts();
    await Terminal.tapScreen(name);
    const first = `ab${redText('あ')}c${redText('漢字')}d${redText('한Ａ')}e`;
    const second = `${redText('漢字')}ab${redText('あ')}`;
    // Use the remote PTY's real column count rather than assuming a desktop-sized grid.
    await Terminal.run(`set -- $(stty size); printf '\\033[2J\\033[H\\n\\n${first}\\n${second}\\n'; printf '%*s' "$(($2-1))" '' | tr ' ' a; printf '${redText('あ')}\\n'`);
    await Terminal.textEventually(name, /abあc漢字d한Ａe/);
    await inWebView(async () => {
      const geometry = await browser.execute(() => {
        const screen = document.querySelector('.xterm-screen')!.getBoundingClientRect();
        const all = Array.from(document.querySelectorAll('.xterm-rows > div'));
        const index = all.findIndex(row => row.textContent?.includes('abあc漢字d한Ａe'));
        const latin = Array.from(all[index]?.querySelectorAll('span') ?? []).find(span => span.textContent === 'ab');
        if (!latin) throw new Error('The first mixed-width terminal row was not drawn');
        const cellWidth = latin.getBoundingClientRect().width / 2;
        const style = getComputedStyle(latin);
        return {cellWidth, dpr: devicePixelRatio, fontSize: parseFloat(style.fontSize), fontFamily: style.fontFamily,
          columns: Math.round(screen.width / cellWidth), rows: all.slice(index, index + 4).map(row => {
            const rect = row.getBoundingClientRect();
            return {x: rect.left - screen.left, y: rect.top - screen.top, height: rect.height, text: row.textContent?.trimEnd()};
          })};
      });
      expect(geometry.fontFamily).toContain('lazysh-font-');
      expect(geometry.fontFamily).toMatch(/lazysh-font-[a-f0-9-]+-cjk/);
      expect(geometry.columns).toBeGreaterThan(15);
      expect(geometry.rows.map(row => row.text)).toEqual(['abあc漢字d한Ａe', '漢字abあ', 'a'.repeat(geometry.columns - 1), 'あ']);
      const screen = await screenBox(() => $('.xterm-screen'));
      const screenshot = await inNative(() => browser.takeScreenshot());
      const counts = [15, 8, geometry.columns, 4];
      const expected = ['llcclcccclccccl', 'ccccllcc', `${'l'.repeat(geometry.columns - 1)}.`, 'cc..'];
      const glyphColumns = [[2, 5, 7, 10, 12], [0, 2, 6], [], [0]];
      const requests = geometry.rows.map((row, index) => ({
        x: screen.x + row.x * geometry.dpr, y: screen.y + row.y * geometry.dpr,
        height: row.height * geometry.dpr, cells: counts[index], glyphs: [],
      }));
      const cellPixels = geometry.cellWidth * geometry.dpr;
      const measured = await browser.execute(pixelRows, screenshot, cellPixels, requests);
      // The fixture's box is 1 em wide and starts 0.1 em in from a two-cell advance.
      const boxWidth = geometry.fontSize * geometry.dpr, tolerance = Math.ceil(geometry.dpr);
      for (const [index, row] of measured.entries()) {
        expect(row.cells.map(cell => cell.cjk ? (cell.latin ? '!' : 'c') : cell.latin ? 'l' : '.').join('')).toBe(expected[index]);
        expect(row.boxes).toHaveLength(glyphColumns[index].length);
        for (const [glyph, column] of glyphColumns[index].entries()) {
          expect(Math.abs(row.boxes[glyph].start - (column * cellPixels + boxWidth * 0.1))).toBeLessThanOrEqual(tolerance);
          expect(Math.abs(row.boxes[glyph].width - boxWidth)).toBeLessThanOrEqual(tolerance);
        }
      }
    });
  });
});
