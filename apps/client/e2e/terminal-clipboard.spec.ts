import {expect,type Page} from '@playwright/test';
import {test} from './fixtures/terminalBackend';
import {nativeBinary,open,output,readClipboard,tap} from './fixtures/clipboardTerminal';
import {pressMore} from './fixtures/toolbarMore';
import {onAdapter,screenText,terminalCell,terminalSize,terminalViewport} from './fixtures/terminalState';

test.use({syntheticBackend:!!nativeBinary});
const encode=(text:string)=>Buffer.from(text,'utf8').toString('base64');


test.describe('remote clipboard (OSC 52)',()=>{
  const requests:[string,(text:string)=>string][]=[
    ['plain',text=>`\x1b]52;c;${encode(text)}\x07`],
    ['tmux passthrough',text=>`\x1bPtmux;\x1b\x1b]52;c;${encode(text)}\x07\x1b\\`],
    ['tmux passthrough with a wrapped ST',text=>`\x1bPtmux;\x1b\x1b]52;c;${encode(text)}\x1b\x1b\\\x1b\\`],
    ['screen passthrough',text=>`\x1bP\x1b]52;c;${encode(text)}\x07\x1b\\`],
  ];
  for(const [name,wrap] of requests)test(`${name} asks first and Allow writes the real clipboard`,async({page})=>{
    await open(page);
    const text=`OSC52 ${name} · 世界`;
    const sequence=wrap(text);
    // Chunk boundaries inside the escape sequence must not matter.
    for(const part of [sequence.slice(0,5),sequence.slice(5,17),sequence.slice(17)])await output(page,part);
    await output(page,'VISIBLE_AFTER');
    const region=page.getByRole('region',{name:'Remote clipboard request',exact:true});
    await expect(region).toContainText(text);
    await expect.poll(()=>screenText(page)).toContain('VISIBLE_AFTER');
    expect(await readClipboard(page)).toBe('BEFORE');
    await region.getByRole('button',{name:'Allow this copy',exact:true}).click();
    await expect(region).toHaveCount(0);
    await expect.poll(()=>readClipboard(page)).toBe(text);
  });

  test('Deny, queries and oversized requests never touch the clipboard',async({page})=>{
    await open(page);
    const region=page.getByRole('region',{name:'Remote clipboard request',exact:true});
    await output(page,`\x1bPtmux;\x1b\x1b]52;c;${encode('DENIED')}\x07\x1b\\`);
    await region.getByRole('button',{name:'Deny',exact:true}).click();
    await expect(region).toHaveCount(0);
    await output(page,'\x1b]52;c;?\x07');
    await output(page,`\x1b]52;c;${Buffer.alloc(65537,'a').toString('base64')}\x07`);
    await output(page,'SETTLED');
    await expect.poll(()=>screenText(page)).toContain('SETTLED');
    await expect(region).toHaveCount(0);
    expect(await readClipboard(page)).toBe('BEFORE');
    expect(await page.evaluate(()=>window.simpleShortcutWrites)).toEqual([]);
  });
});

test('toolbar Paste sends the real clipboard text to the terminal',async({page})=>{
  await open(page);
  await page.evaluate(()=>navigator.clipboard.writeText('pasted from clipboard'));
  const paste=page.locator('.terminal-keys').getByRole('button',{name:'paste',exact:true});
  await paste.click();
  await expect.poll(()=>page.evaluate(()=>window.simpleShortcutWrites.join(''))).toBe('pasted from clipboard');
});

test.describe('touch selection',()=>{
  test.beforeEach(({},testInfo)=>test.skip(testInfo.project.name!=='phone','Requires touch input.'));
  // Rows 2-5 stay blank so the selection handles and actions never cover the next target.
  const rows=['first OWNED_WORD tail','second line','','','','','third LAST_WORD end'];
  /** A still finger held past the long-press delay, optionally moved before lifting. */
  async function hold(page:Page,from:{x:number;y:number},then:{x:number;y:number}[]=[]) {
    const input=await page.context().newCDPSession(page);
    await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
    await page.waitForTimeout(650);
    for(const point of then)await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point]});
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await input.detach();
  }
  const selected=(page:Page)=>onAdapter(page,adapter=>adapter.hasSelection());

  test('long-press selects the word, Copy writes it and a second long-press extends raw rows',async({page})=>{
    await open(page);
    await output(page,`\x1b[2J\x1b[H${rows.join('\r\n')}`);
    await expect.poll(()=>screenText(page)).toContain('LAST_WORD');
    const copy={click:()=>pressMore(page,'Copy')};
    await hold(page,await terminalCell(page,0,9));
    await expect.poll(()=>selected(page)).toBe(true);
    await copy.click();
    await expect.poll(()=>readClipboard(page)).toBe('OWNED_WORD');
    await hold(page,await terminalCell(page,6,9));
    await copy.click();
    await expect.poll(()=>readClipboard(page)).toBe('OWNED_WORD tail\nsecond line\n\n\n\n\nthird LAST_WORD');
    // A long-press inside the selection starts a new one at that word.
    await hold(page,await terminalCell(page,1,2));
    await copy.click();
    await expect.poll(()=>readClipboard(page)).toBe('second');
    expect(await page.evaluate(()=>window.simpleShortcutWrites)).toEqual([]);
  });

  for(const order of ['move then hold','hold then move'])test(`a finger that moves (${order}) scrolls history and selects nothing`,async({page})=>{
    await open(page);
    await output(page,Array.from({length:200},(_,i)=>`history ${i}`).join('\r\n'));
    // The reader follows the 200 lines to the end of the history.
    await expect.poll(async()=>{const {following,length}=await terminalViewport(page);return following&&length>=200;}).toBe(true);
    const before=(await terminalViewport(page)).top;
    const start=await terminalCell(page,4,4);
    const input=await page.context().newCDPSession(page);
    await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[start]});
    if(order==='hold then move')await page.waitForTimeout(650);
    for(let step=1;step<=6;step++)await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x,y:start.y+step*30}]});
    if(order==='move then hold')await page.waitForTimeout(650);
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await input.detach();
    await expect.poll(async()=>(await terminalViewport(page)).top).toBeLessThan(before);
    expect(await selected(page)).toBe(false);
  });
});

test.describe('host file paths in the output',()=>{
  const log='/var/log/build.log',home='/home/fixture/notes/todo.md';
  test('leaves the file closed when a touch starts below the terminal grid',async({page},testInfo)=>{
    test.skip(testInfo.project.name!=='phone','Touch starts in a phone-sized xterm gutter.');
    test.skip(!!nativeBinary,'The gutter below the grid is xterm DOM geometry; the native canvas has none.');
    await page.setViewportSize({width:412,height:376});
    await page.addInitScript(path=>{window.simpleShortcutFiles={[path]:'# todo'};},home);
    await open(page);
    await page.setViewportSize({width:412,height:381});
    const gutter=()=>page.evaluate(()=>{
      const terminal=document.querySelector('.terminal-canvas .xterm')!;
      const screen=terminal.querySelector('.xterm-screen')!;
      const bottom=screen.getBoundingClientRect().bottom;
      const gap=terminal.getBoundingClientRect().bottom-bottom;
      return {gap,y:bottom+gap/2};
    });
    await expect.poll(async()=>(await gutter()).gap).toBeGreaterThan(3);
    const {rows}=await terminalSize(page);
    const path='see ~/notes/todo.md';
    await output(page,`\x1b[2J\x1b[${rows};1H${path}`);
    await expect.poll(()=>screenText(page)).toContain(path);
    const {x}=await terminalCell(page,rows-1,8);
    const {y}=await gutter();
    await page.touchscreen.tap(x,y);
    // Let the compatibility mouse events and the fixture's resolved stat reach the view.
    await page.evaluate(async()=>{for(let frame=0;frame<2;frame++)await new Promise(requestAnimationFrame);});
    const file=page.getByRole('region',{name:'Host file',exact:true});
    await expect(file).toHaveCount(0);

    await output(page,`\x1b[2J\x1b[H${path}`);
    await expect.poll(()=>screenText(page)).toContain(path);
    await tap(page,testInfo,0,8);
    await expect(file).toContainText(home);
  });
  test('an existing path offers View, Download and Copy path; prose and missing files stay plain',async({page},testInfo)=>{
    await page.addInitScript(([log,home])=>{window.simpleShortcutFiles={[log]:'first line\nsecond line',[home]:'# todo'};},[log,home]);
    await open(page);
    await output(page,`\x1b[2J\x1b[Hwrote ${log}:2 now\r\nsee ~/notes/todo.md\r\nmissing /no/such/file.txt\r\n`);
    await expect.poll(()=>screenText(page)).toContain('missing /no/such/file.txt');
    const region=page.getByRole('region',{name:'Host file',exact:true});
    // The host is asked about each candidate before it becomes a link: the missing file never opens a sheet.
    await tap(page,testInfo,2,12);
    await expect.poll(()=>page.evaluate(()=>window.simpleShortcutHostCalls)).toContain('host_file_stat /no/such/file.txt');
    await tap(page,testInfo,2,12);
    await page.waitForTimeout(300);
    await expect(region).toHaveCount(0);
    await expect(async()=>{await tap(page,testInfo,0,10);await expect(region).toBeVisible({timeout:1000});}).toPass();
    await expect(region).toContainText(log);
    await expect(region).toContainText('Line 2');
    await region.getByRole('button',{name:'View',exact:true}).click();
    await expect(region).toContainText('second line');
    await region.getByRole('button',{name:'Download',exact:true}).click();
    await expect(region).toContainText('Saved to /downloads/saved.');
    await region.getByRole('button',{name:'Copy path',exact:true}).click();
    await expect.poll(()=>readClipboard(page)).toBe(log);
    expect(await page.evaluate(()=>window.simpleShortcutHostCalls)).toContain('host_file_deliver save');
    await region.getByRole('button',{name:'Dismiss file',exact:true}).click();
    await expect(region).toHaveCount(0);
  });
  test('~/ resolves against the host home and a relative path against the OSC 7 directory',async({page},testInfo)=>{
    await page.addInitScript(([home])=>{window.simpleShortcutFiles={[home]:'# todo','/work/app/src/main.rs':'fn main() {}'};},[home]);
    await open(page);
    const region=page.getByRole('region',{name:'Host file',exact:true});
    await output(page,`\x1b[2J\x1b[Hsee ~/notes/todo.md\r\n`);
    await expect(async()=>{await tap(page,testInfo,0,8);await expect(region).toBeVisible({timeout:1000});}).toPass();
    await expect(region).toContainText(home);
    await region.getByRole('button',{name:'Dismiss file',exact:true}).click();
    await output(page,`\x1b]7;file://host/work/app\x07\x1b[2J\x1b[Herror in ./src/main.rs:3:9\r\n`);
    await expect(async()=>{await tap(page,testInfo,0,14);await expect(region).toBeVisible({timeout:1000});}).toPass();
    await expect(region).toContainText('/work/app/src/main.rs');
  });
});
