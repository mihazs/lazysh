import AxeBuilder from '@axe-core/playwright';
import {expect,type Locator,type Page,type TestInfo} from '@playwright/test';
import {test} from './fixtures/terminalBackend';
import {nativeBinary,open,output,readClipboard,tap} from './fixtures/clipboardTerminal';
import {onAdapter,screenText,terminalBounds,terminalCell,terminalSize} from './fixtures/terminalState';
import {touchscreen} from './fixtures/touchscreen';
import {shrinkTerminalForKeyboard} from './fixtures/visualViewport';

test.use({syntheticBackend:!!nativeBinary});
const opened=(page:Page)=>page.evaluate(()=>window.simpleShortcutOpened);
const menu=(page:Page)=>page.getByRole('menu');
const url='https://example.invalid/a/b?q=1&r=(two)';
const screenWith=async(page:Page,text:string,shown=text.slice(0,16))=>{
  await output(page,`\x1b[2J\x1b[H${text}`);
  await expect.poll(()=>screenText(page)).toContain(shown);
};
/** xterm offers a link only after the pointer reached it, so a first press may only arrive; it stops at the first one that opens. */
const tapUntilOpened=(page:Page,testInfo:TestInfo,row:number,column:number)=>expect(async()=>{
  await tap(page,testInfo,row,column);
  await expect.poll(()=>opened(page),{timeout:1000}).not.toEqual([]);
}).toPass();
type Touch=Awaited<ReturnType<typeof touchscreen>>;
/** A still finger held past the long-press delay, then lifted. */
async function hold(page:Page,{send}:Touch,row:number,column:number) {
  await send('touchStart',[await terminalCell(page,row,column)]);
  await page.waitForTimeout(650);
  await send('touchEnd',[]);
}
/** A finger tap on an element; the desktop project has a mouse and emulates a touch screen only for these gestures. */
async function touchTap({send}:Touch,target:Locator) {
  const box=(await target.boundingBox())!;
  await send('touchStart',[{x:box.x+box.width/2,y:box.y+box.height/2}]);
  await send('touchEnd',[]);
}
const editorFocused=(page:Page)=>page.evaluate(()=>document.activeElement?.matches('[data-terminal-editor]')??false);

test.describe('a tap or click opens the URL on this device',()=>{
  test('a printed URL opens at once, without a confirmation bar, and trailing punctuation is left out',async({page},testInfo)=>{
    await open(page);
    await screenWith(page,`see ${url}.\r\nplain text\r\n`);
    await tapUntilOpened(page,testInfo,0,12);
    expect(await opened(page)).toEqual([url]);
    await expect(menu(page)).toHaveCount(0);
    await expect(page.getByRole('region',{name:/link/i})).toHaveCount(0);
    await tap(page,testInfo,1,3);
    await page.waitForTimeout(300);
    expect(await opened(page)).toEqual([url]);
    expect(await page.evaluate(()=>window.simpleShortcutWrites)).toEqual([]);
  });
  for(const [name,wrap] of [
    ['soft-wrapped by the terminal',(text:string)=>text],
    ['broken at the last column by a program or multiplexer',(text:string,columns:number)=>text.match(new RegExp(`.{1,${columns}}`,'g'))!.join('\r\n')],
  ] as const)test(`the second row of a URL ${name} opens the whole URL`,async({page},testInfo)=>{
    await open(page);
    const {columns}=await terminalSize(page);
    const long=`https://example.invalid/${'long-path-segment/'.repeat(Math.ceil(columns/18)+1)}end?q=1&r=two`;
    await screenWith(page,`${wrap(long,columns)}\r\nnext line\r\n`,'next line');
    await tapUntilOpened(page,testInfo,1,2);
    expect(await opened(page)).toEqual([long]);
  });
  test('an application hyperlink (OSC 8) opens its target, never the text it shows',async({page},testInfo)=>{
    await open(page);
    await screenWith(page,'\x1b]8;;https://owned.invalid/target?a=1\x1b\\https://shown.invalid/label\x1b]8;;\x1b\\ https://other.invalid/plain\r\n','https://shown.invalid/label');
    await tapUntilOpened(page,testInfo,0,2);
    expect(await opened(page)).toEqual(['https://owned.invalid/target?a=1']);
  });
});

test.describe('a right click shows Copy, Open and Open on host for the URL under it',()=>{
  test.beforeEach(({},testInfo)=>test.skip(testInfo.project.name!=='desktop','A right click needs a mouse.'));
  async function rightClick(page:Page,row:number,column:number) {
    const target=await terminalCell(page,row,column);
    await page.mouse.move(target.x,target.y);
    await page.mouse.click(target.x,target.y,{button:'right'});
  }
  test('names the full target, copies it and opens it only on request',async({page})=>{
    await open(page);
    await screenWith(page,`see ${url}, then stop\r\nplain text\r\n`);
    await rightClick(page,0,12);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAccessibleName(url);
    await expect(page.getByRole('menuitem')).toHaveText(['Copy','Open']);
    expect(await opened(page)).toEqual([]);
    await page.getByRole('menuitem',{name:/^Copy$/}).click();
    await expect(menu(page)).toHaveCount(0);
    await expect.poll(()=>readClipboard(page)).toBe(url);
    await rightClick(page,0,12);
    await page.getByRole('menuitem',{name:/^Open$/}).click();
    await expect.poll(()=>opened(page)).toEqual([url]);
    await expect(menu(page)).toHaveCount(0);
  });
  test('is reached from the keyboard, passes axe and gives the terminal its focus back',async({page})=>{
    await open(page);
    await screenWith(page,`see ${url}\r\n`);
    await rightClick(page,0,12);
    await expect(page.getByRole('menuitem',{name:/^Copy$/})).toBeFocused();
    expect((await new AxeBuilder({page}).include('.terminal-link-menu').analyze()).violations.map(violation=>violation.id)).toEqual([]);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem',{name:/^Open$/})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect.poll(()=>editorFocused(page)).toBe(true);
    await rightClick(page,0,12);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(()=>opened(page)).toEqual([url]);
  });
  test('fits an open desktop popover to the resized viewport without moving focus',async({page})=>{
    await open(page);
    const {rows,columns}=await terminalSize(page);
    const row=rows-4, column=columns-url.length-2;
    await output(page,'\x1b[2J\x1b['+(row+1)+';'+(column+1)+'H'+url);
    await expect.poll(()=>screenText(page)).toContain(url);
    await rightClick(page,row,column+2);
    const popover=page.locator('.terminal-link-menu');
    const focused=page.getByRole('menuitem',{name:/^Open$/});
    await expect(page.getByRole('menuitem',{name:'Copy'})).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(focused).toBeFocused();

    for(const height of [480,120]) {
      const width=760;
      await page.setViewportSize({width,height});
      await expect.poll(async()=>{
        const box=await popover.boundingBox();
        return !!box && box.x>=7 && box.y>=7 && box.x+box.width<=width-7 && box.y+box.height<=height-7;
      }).toBe(true);
      await expect(focused).toBeFocused();
    }
    await expect.poll(()=>popover.evaluate(element=>element.scrollHeight>element.clientHeight)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect.poll(()=>editorFocused(page)).toBe(true);
  });
  test('stays out of the way of a click on plain text and closes on a click elsewhere',async({page})=>{
    await open(page);
    await screenWith(page,`see ${url}\r\nplain text here\r\n`);
    await rightClick(page,1,3);
    await expect(menu(page)).toHaveCount(0);
    await rightClick(page,0,12);
    await expect(menu(page)).toBeVisible();
    const box=(await menu(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y+box.height).toBeLessThanOrEqual(850);
    await page.mouse.click(5,5);
    await expect(menu(page)).toHaveCount(0);
    expect(await opened(page)).toEqual([]);
  });
});

test.describe('touch and hold shows the same menu',()=>{
  test('keeps the terminal where it is and focused, sits above the soft keyboard and selects no word',async({page},testInfo)=>{
    await open(page);
    await screenWith(page,`see ${url}\r\nplain WORD here\r\n`);
    // Emulating a touch screen changes the desktop layout, so it is on before anything is measured.
    const touch=await touchscreen(page,testInfo);
    const before=await shrinkTerminalForKeyboard(page,320);
    await hold(page,touch,0,12);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveAccessibleName(url);
    expect(await terminalBounds(page)).toEqual(before);
    expect(await onAdapter(page,adapter=>adapter.hasSelection())).toBe(false);
    // A phone's menu never takes focus, or its soft keyboard would close; a popover takes it for the keyboard.
    expect(await editorFocused(page)).toBe(testInfo.project.name==='phone');
    const box=(await menu(page).boundingBox())!;
    const viewport=page.viewportSize()!;
    if(testInfo.project.name==='phone')expect(box.y+box.height).toBeLessThanOrEqual(viewport.height-320+1);
    expect(await opened(page)).toEqual([]);
    // Tapping Copy must not move focus out of the terminal either.
    await touchTap(touch,page.getByRole('menuitem',{name:/^Copy$/}));
    await expect(menu(page)).toHaveCount(0);
    await expect.poll(()=>readClipboard(page)).toBe(url);
    await expect.poll(()=>editorFocused(page)).toBe(true);
  });
  test('Open hands the URL to this device and a hold off a URL still selects a word',async({page},testInfo)=>{
    await open(page);
    await screenWith(page,`see ${url}\r\nplain WORD here\r\n`);
    const touch=await touchscreen(page,testInfo);
    await hold(page,touch,1,7);
    await expect.poll(()=>onAdapter(page,adapter=>adapter.selectedText())).toBe('WORD');
    await expect(menu(page)).toHaveCount(0);
    await hold(page,touch,0,12);
    await expect(menu(page)).toBeVisible();
    await touchTap(touch,page.getByRole('menuitem',{name:/^Open$/}));
    await expect.poll(()=>opened(page)).toEqual([url]);
  });
});
