import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {emulateVisualViewportKeyboard,setKeyboard} from './fixtures/softKeyboard';
import {designWork,workMessages} from './fixtures/agentDesignConversation';

const boxOf=async(locator:Locator)=>(await locator.boundingBox())!;
const longDraft=(lines:number)=>Array.from({length:lines},(_,line)=>`line ${line+1} of a long prompt`).join('\n');
/** Opens the working agent with a draft too long for the capped field, and returns the controls the editor shares with the composer. */
async function openLong(page:Page,lines=60) {
  const agent=await openAgentView(page,{theme:'forest',messages:workMessages,work:designWork,state:'working',activity:'working'});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill(longDraft(lines));
  return {agent,field,layer:page.locator('.agent-composer[data-expanded]'),expand:agent.getByRole('button',{name:'Expand editor'}),collapse:agent.getByRole('button',{name:'Collapse editor'})};
}
/** The layer, the field and every control are inside the visible viewport, and the controls keep their 44 px targets. */
async function expectFilled(page:Page,layer:Locator,field:Locator,fill:number) {
  const {width,height}=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));
  const frame=await boxOf(layer);
  expect(frame).toMatchObject({x:0,y:0,width,height});
  // The layer is the top thing on the page: nothing of the Agent view or the app bars is drawn over its corners and its middle.
  for(const [x,y] of [[2,2],[width-3,2],[2,height-3],[width-3,height-3],[width/2,height/2]])
    expect(await page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('.agent-composer[data-expanded]'),[x,y]),`point ${x},${y}`).toBe(true);
  const text=await boxOf(field);
  expect(text.height,'the field fills the layer').toBeGreaterThan(height*fill);
  expect(text.y+text.height).toBeLessThanOrEqual(height);
  expect(await field.evaluate(element=>element.scrollHeight>element.clientHeight&&getComputedStyle(element).overflowY==='auto'),'the text scrolls inside the field').toBe(true);
  for(const button of await layer.locator('.agent-composer-field > button:visible, .agent-composer-send:visible').all()) {
    const box=await boxOf(button);
    expect(box.y+box.height,'the controls stay on screen').toBeLessThanOrEqual(height);
    expect(box.x+box.width).toBeLessThanOrEqual(width);
    expect(Math.min(box.width,box.height),'a 44 px target').toBeGreaterThanOrEqual(43.5);
  }
}

for(const [name,viewport,fill] of [['390x844',{width:390,height:844},0.6],['320x480',{width:320,height:480},0.4],['desktop',{width:1280,height:850},0.6]] as const)
  test.describe(`the full-screen editor at ${name}`,()=>{
    test.use({viewport,isMobile:viewport.width<600,hasTouch:viewport.width<600});

    test('is offered only at the height limit, covers the viewport and returns the same text, caret and focus on Escape',async({page})=>{
      const {agent,field,layer,expand}=await openLong(page,3);
      await expect(expand).toBeHidden();
      const draft=longDraft(80);
      await field.fill(draft);await expect(expand).toBeVisible();
      const collapsed=await boxOf(agent.locator('.agent-composer'));
      expect(collapsed.height).toBeLessThan(viewport.height*0.5);
      await field.evaluate(element=>{const area=element as HTMLTextAreaElement;area.setSelectionRange(100,100);area.scrollTop=40;});
      await expand.click();
      await expect(layer).toBeVisible();
      await expectFilled(page,layer,field,fill);
      // The same field, with the same caret, and the layer is the one modal dialog.
      await expect(layer).toHaveAttribute('aria-modal','true');
      await expect(field).toBeFocused();
      expect(await field.evaluate(element=>(element as HTMLTextAreaElement).selectionStart)).toBe(100);
      // Stop and the other controls of the composer stay reachable.
      for(const name of ['Send to the agent','Add attachment','Request stop','Collapse editor'])await expect(layer.getByRole('button',{name}),name).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(layer).toHaveCount(0);
      await expect(field).toHaveValue(draft);await expect(field).toBeFocused();
      expect(await field.evaluate(element=>(element as HTMLTextAreaElement).selectionStart)).toBe(100);
      expect(Math.abs((await boxOf(agent.locator('.agent-composer'))).height-collapsed.height)).toBeLessThan(2);
    });

    test('collapses with its own button, scrolls a very long draft and sends from the editor',async({page})=>{
      const {agent,field,layer,expand,collapse}=await openLong(page,2000);
      await expand.click();await expectFilled(page,layer,field,fill);
      await field.evaluate(element=>{element.scrollTop=element.scrollHeight;});
      expect(await field.evaluate(element=>element.scrollTop)).toBeGreaterThan(1000);
      await collapse.click();await expect(layer).toHaveCount(0);await expect(field).toBeFocused();
      await expect(field).toHaveValue(longDraft(2000));
      await expand.click();
      await layer.getByRole('button',{name:'Send to the agent'}).click();
      await expect(layer).toHaveCount(0);
      await expect(field).toHaveValue('');
      const sent=await page.evaluate(()=>window.agentViewDesign.inputs.filter(input=>input.kind==='input'));
      expect(sent).toHaveLength(1);
      expect(agent).toBeTruthy();
    });
  });

test.describe('the full-screen editor with the on-screen keyboard',()=>{
  test.use({viewport:{width:390,height:500},isMobile:true,hasTouch:true});

  test('stays inside the shrunk viewport with the caret at the end in view, and collapses back to the composer',async({page})=>{
    const {field,layer,expand,collapse}=await openLong(page,80);
    await field.focus();
    await expand.click();
    await setKeyboard(page,true);
    await expect(layer).toBeVisible();
    await expectFilled(page,layer,field,0.3);
    // Typing at the end keeps the caret line above the keyboard, inside the field.
    await field.evaluate(element=>{const area=element as HTMLTextAreaElement;area.setSelectionRange(area.value.length,area.value.length);area.scrollTop=0;});
    await page.keyboard.type('\nthe last line');
    expect(await field.evaluate(element=>element.scrollHeight-element.clientHeight-element.scrollTop)).toBeLessThanOrEqual(2);
    await collapse.click();await expect(layer).toHaveCount(0);
    await expect(field).toBeFocused();await expect(field).toHaveValue(/the last line$/);
    const viewport=await page.evaluate(()=>window.innerHeight);
    const composer=await boxOf(page.locator('.agent-composer'));
    expect(composer.y).toBeGreaterThanOrEqual(0);expect(composer.y+composer.height).toBeLessThanOrEqual(viewport);
  });

  test('lifts over a keyboard that only shrinks the visual viewport, as WebKit does',async({page})=>{
    const {field,layer,expand}=await openLong(page,80);
    const showKeyboard=await emulateVisualViewportKeyboard(page);
    await expand.click();
    await showKeyboard(200);
    await expect(layer).toBeVisible();
    await expect.poll(()=>layer.evaluate(element=>element.style.getPropertyValue('--composer-keyboard'))).toBe('200px');
    const height=await page.evaluate(()=>window.visualViewport!.height);
    for(const control of await layer.locator('button:visible').all()) {
      const box=await boxOf(control);
      expect(box.y+box.height,'every control is above the keyboard').toBeLessThanOrEqual(height+1);
    }
    const text=await boxOf(field);expect(text.y+text.height).toBeLessThanOrEqual(height);
  });
});
