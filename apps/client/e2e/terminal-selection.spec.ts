import {expect,type CDPSession,type Page} from '@playwright/test';
import {test} from './fixtures/terminalBackend';
import {requestedBackend} from '../src/e2eTerminalBackend';

import {cell,historyLines,longPress,mountHistory,scrollHistory,settle} from './fixtures/terminalHistory';
import {onAdapter,terminalBounds,terminalRows,terminalViewport} from './fixtures/terminalState';
import {controlContrast} from './fixtures/controlContrast';

test.use({syntheticBackend:true});

const output=(page:Page,lines:string[])=>page.evaluate(lines=>window.ownedHistory.output(lines),lines);
const readClipboard=(page:Page)=>page.evaluate(()=>navigator.clipboard.readText());
const actions=(page:Page)=>page.getByRole('toolbar',{name:'Selection actions',exact:true});
const handle=(page:Page,which:'start'|'end')=>page.locator(`[data-selection-handle="${which}"]`);
test.afterEach(async({page})=>{await page.evaluate(()=>window.ownedHistory?.dispose());});

async function open(page:Page,mosh:boolean) {
  await mountHistory(page,mosh,true,false,undefined,requestedBackend()??'xterm');
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(page.url()).origin});
  await page.evaluate(()=>navigator.clipboard.writeText('BEFORE'));
  await output(page,historyLines(300));await settle(page);
}
const screenEdges=async(page:Page)=>{const screen=(await terminalBounds(page))!;return {top:screen.top,bottom:screen.top+screen.height};};
const scrollToRow=(page:Page,row:number)=>onAdapter(page,(adapter,row)=>adapter.scroll({kind:'toRow',row}),row);
/** The selection's cells, and the text the terminal's rows hold under them, read independently of the selection's own text. */
function selected(page:Page) {
  return onAdapter(page,adapter=>{
    const {start,end}=adapter.getSelection()!.range,{columns}=adapter.size(),{top,rows}=adapter.viewport();
    const held=Array.from({length:end.y-start.y+1},(_,i)=>adapter.readRows!(start.y+i,1,{start:i===0?start.x:0,end:start.y+i===end.y?end.x+1:columns})[0]);
    return {start,end,text:held.join('\n'),viewportY:top,rows};
  });
}
async function touch(page:Page) {return page.context().newCDPSession(page);}
/** Drags a handle to `to`, holds it there until `until` holds, then lifts. */
async function dragHandle(page:Page,input:CDPSession,which:'start'|'end',to:{x:number;y:number},until:()=>Promise<boolean>) {
  const box=(await handle(page,which).boundingBox())!,from={x:box.x+box.width/2,y:box.y+box.height/2};
  await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
  for(let step=1;step<=4;step++)await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:from.x+(to.x-from.x)*step/4,y:from.y+(to.y-from.y)*step/4}]});
  await expect.poll(until,{timeout:15000}).toBe(true);
  await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
/** A Shift-held mouse drag, which forces a local selection even while the remote app reports the mouse. */
async function shiftDrag(page:Page,from:{x:number;y:number},to:{x:number;y:number},steps:number) {
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x,from.y);await page.mouse.down();await page.mouse.move(to.x,to.y,{steps});await page.mouse.up();
  await page.keyboard.up('Shift');
}
async function copyMatches(page:Page) {
  const expected=await selected(page);
  await actions(page).getByRole('button',{name:'Copy',exact:true}).click();
  await expect.poll(()=>readClipboard(page)).toBe(expected.text);
  return expected;
}

for(const mosh of [false,true])test.describe(mosh?'Mosh terminal':'SSH terminal',()=>{
  test('touch handles extend a selection through scrolled history past either edge',async({page},testInfo)=>{
    test.skip(testInfo.project.name!=='phone','Touch handles.');
    await open(page,mosh);
    await scrollToRow(page,100);await settle(page);
    await longPress(page,await cell(page,2,3));
    await expect(handle(page,'end')).toBeVisible();await expect(actions(page)).toBeVisible();
    const first=await selected(page);
    expect(first.text).toMatch(/^HISTORY_\d{4}$/);
    const input=await touch(page),edges=await screenEdges(page),begin=first.viewportY;
    // Past the bottom edge the view scrolls down through history until the selection spans more than a screen.
    await dragHandle(page,input,'end',{x:(await cell(page,0,6)).x,y:edges.bottom+40},async()=>(await selected(page)).viewportY>begin+first.rows+5);
    const down=await copyMatches(page);
    expect(down.end.y-down.start.y).toBeGreaterThan(down.rows);
    expect(down.text.split('\n').length).toBe(down.end.y-down.start.y+1);
    expect(down.text.startsWith(first.text)).toBe(true);
    await settle(page);
    // A new selection near the bottom; its start handle goes past the top edge.
    await longPress(page,await cell(page,first.rows-2,3));
    await expect(handle(page,'start')).toBeVisible();
    const low=await selected(page);
    await dragHandle(page,input,'start',{x:(await cell(page,0,2)).x,y:edges.top-40},async()=>(await selected(page)).viewportY<low.viewportY-low.rows-5);
    const up=await copyMatches(page);
    expect(up.end.y-up.start.y).toBeGreaterThan(up.rows);
    expect(up.end).toEqual(low.end);
    await input.detach();
  });

  test('a selection survives streaming output and finger or wheel scrolling',async({page},testInfo)=>{
    const phone=testInfo.project.name==='phone';
    await open(page,mosh);
    await scrollToRow(page,120);await settle(page);
    if(phone)await longPress(page,await cell(page,3,2));
    else {const at=await cell(page,3,2);await page.mouse.dblclick(at.x,at.y);}
    await expect(actions(page)).toBeVisible();
    const before=await selected(page);
    for(let chunk=0;chunk<3;chunk++){await output(page,historyLines(30,1000+chunk*30));await settle(page);}
    expect(await selected(page)).toEqual(before);
    await scrollHistory(page,phone,6);
    const scrolled=await selected(page);
    expect({start:scrolled.start,end:scrolled.end,text:scrolled.text}).toEqual({start:before.start,end:before.end,text:before.text});
    expect(scrolled.viewportY).toBeLessThan(before.viewportY);
    await copyMatches(page);
  });

  test('a selection keeps its text when the terminal is resized and wraps its lines differently',async({page},testInfo)=>{
    const phone=testInfo.project.name==='phone';
    test.skip(mosh,'Mosh follows the host canonical size and clears a selection its resize clips (moshResize.ts).');
    await open(page,mosh);
    await output(page,historyLines(9,5000,true));await settle(page);
    // The first of the wrapped lines is on the screen once the output has been followed.
    const row=(await terminalRows(page)).findIndex(text=>text.startsWith('HISTORY_5000_w'));
    expect(row).toBeGreaterThanOrEqual(0);
    if(phone)await longPress(page,await cell(page,row,3));
    else {const at=await cell(page,row,3);await page.mouse.dblclick(at.x,at.y);}
    await expect(actions(page)).toBeVisible();
    const before=await selected(page);
    expect(before.text).toMatch(/^HISTORY_5000_w+/);
    const size=page.viewportSize()!;
    // Narrower, then wider than it started: the line wraps at other columns each time.
    for(const width of [size.width-80,size.width+40]){
      await page.setViewportSize({width,height:size.height});await settle(page);
      await expect(actions(page)).toBeVisible();
      await actions(page).getByRole('button',{name:'Copy',exact:true}).focus();
      expect(await onAdapter(page,adapter=>adapter.selectedText())).toBe(before.text);
    }
    await actions(page).getByRole('button',{name:'Copy',exact:true}).click();
    await expect.poll(()=>readClipboard(page)).toBe(before.text);
  });

  test('mouse drag selection scrolls past the bottom edge and copies every selected row',async({page},testInfo)=>{
    test.skip(testInfo.project.name!=='desktop','Mouse selection.');
    await open(page,mosh);
    await scrollToRow(page,100);await settle(page);
    const begin=await terminalViewport(page),from=await cell(page,1,4),edges=await screenEdges(page);
    await page.mouse.move(from.x,from.y);await page.mouse.down();
    await page.mouse.move(from.x+30,edges.bottom+30,{steps:4});
    await expect.poll(async()=>(await terminalViewport(page)).top,{timeout:15000}).toBeGreaterThan(begin.top+begin.rows+5);
    await page.mouse.up();
    await expect(actions(page)).toBeVisible();
    const copied=await copyMatches(page);
    expect(copied.end.y-copied.start.y).toBeGreaterThan(copied.rows);
    expect(copied.start).toEqual({x:4,y:begin.top+1});
  });
});

test('alternate screen mouse reporting keeps Shift-drag selection, Select all and Copy screen',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='desktop','Mouse selection.');
  await open(page,false);
  await page.evaluate(()=>window.ownedHistory.raw('\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[H'+Array.from({length:8},(_,i)=>`ALT_ROW_${i} text`).join('\r\n')));
  await settle(page);
  const from=await cell(page,1,0),to=await cell(page,3,3);
  // Drag toward the right edge of the underscore, short of the next cell.
  to.x+=((await cell(page,3,4)).x-to.x)/4;
  await shiftDrag(page,from,to,4);
  await expect(actions(page)).toBeVisible();
  // The remote app received no mouse reports for the forced local selection.
  expect(await page.evaluate(()=>window.ownedHistory.core?.mice??window.ownedHistory.writes.filter(data=>data.startsWith('\x1b[<')))).toEqual([]);
  await copyMatches(page);
  expect(await readClipboard(page)).toBe('ALT_ROW_1 text\nALT_ROW_2 text\nALT_');
  await shiftDrag(page,from,to,2);
  await actions(page).getByRole('button',{name:'Select all',exact:true}).click();
  expect((await selected(page)).text).toBe(await onAdapter(page,adapter=>adapter.readRows!(0,adapter.viewport().length).join('\n')));
  const screen=(await terminalRows(page)).join('\n');
  await actions(page).getByRole('button',{name:'Copy screen',exact:true}).click();
  await expect.poll(()=>readClipboard(page)).toBe(screen);
  await expect(actions(page)).toHaveCount(0);
});

test('a selection keeps what was chosen when a full-screen program redraws the rows under it',async({page},testInfo)=>{
  const phone=testInfo.project.name==='phone';
  await open(page,false);
  await page.evaluate(()=>window.ownedHistory.raw('\x1b[?1049h\x1b[H'+Array.from({length:8},(_,i)=>`ALT_ROW_${i} text`).join('\r\n')));
  await settle(page);
  if(phone)await longPress(page,await cell(page,2,2));
  else {const at=await cell(page,2,2);await page.mouse.dblclick(at.x,at.y);}
  await expect(actions(page)).toBeVisible();
  const chosen=(await selected(page)).text;
  expect(chosen).toBe('ALT_ROW_2');
  // The program scrolls: every row now holds the text of the one below.
  await page.evaluate(()=>window.ownedHistory.raw('\x1b[H'+Array.from({length:8},(_,i)=>`ALT_ROW_${i+1} text`).join('\r\n')));
  await settle(page);
  expect((await selected(page)).text).not.toBe(chosen);
  await actions(page).getByRole('button',{name:'Copy',exact:true}).click();
  await expect.poll(()=>readClipboard(page)).toBe(chosen);
});

test('a tap outside the selection ends it, and a tap on its own cells or actions does not',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='phone','Touch selection.');
  await open(page,false);
  await scrollToRow(page,120);await settle(page);
  await longPress(page,await cell(page,3,2));
  await expect(actions(page)).toBeVisible();
  const input=await touch(page),tap=async(point:{x:number;y:number})=>{
    await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const inside=await cell(page,3,4);
  await tap(inside);
  await page.waitForTimeout(150);
  expect(await onAdapter(page,adapter=>adapter.hasSelection())).toBe(true);
  await tap(await cell(page,8,5));
  await expect(actions(page)).toHaveCount(0);
  expect(await onAdapter(page,adapter=>adapter.hasSelection())).toBe(false);
  // A control away from the terminal ends a selection too.
  await page.evaluate(()=>{const away=document.createElement('div');away.style.cssText='position:fixed;left:0;top:0;width:24px;height:24px;z-index:2000';document.body.append(away);});
  await longPress(page,await cell(page,3,2));
  await expect(actions(page)).toBeVisible();
  await tap({x:12,y:12});
  await expect(actions(page)).toHaveCount(0);
  await input.detach();
});

test('desktop multi-click selects the word and then the full row',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='desktop','Mouse selection.');
  await open(page,false);
  await page.evaluate(()=>window.ownedHistory.raw('\x1b[2J\x1b[8;1Howned_word adjacent'));
  await settle(page);
  const word=await cell(page,7,3);
  await page.mouse.dblclick(word.x,word.y);
  expect((await selected(page)).text).toBe('owned_word');
  await page.mouse.click(word.x,word.y,{clickCount:3});
  expect((await selected(page)).text.trimEnd()).toBe('owned_word adjacent');
});

test('selection actions float on the light theme glass without a painted edge',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='desktop','Mouse selection.');
  await page.addInitScript(()=>localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,appTheme:'paper'})));
  await open(page,false);
  const word=await cell(page,3,2);await page.mouse.dblclick(word.x,word.y);
  await expect(actions(page)).toBeVisible();
  const material=await actions(page).evaluate(node=>{
    const style=getComputedStyle(node),context=document.createElement('canvas').getContext('2d')!;
    context.fillStyle=style.backgroundColor;context.fillRect(0,0,1,1);
    return {fill:Array.from(context.getImageData(0,0,1,1).data),border:style.borderTopColor,blurred:style.backdropFilter.includes('blur(')};
  });
  // Paper's light panel, slightly translucent over a blur, instead of a fixed dark chip with a hard outline.
  expect(material.fill.slice(0,3).every(channel=>channel>=200),`fill ${material.fill}`).toBe(true);
  expect(material.fill[3]).toBeLessThan(255);
  expect({border:material.border,blurred:material.blurred}).toEqual({border:'rgba(0, 0, 0, 0)',blurred:true});
  const text=await actions(page).evaluate(controlContrast,{isolate:true});
  expect(text.length).toBe(3);
  expect(text.filter(sample=>sample.ratio<4.5)).toEqual([]);
});
