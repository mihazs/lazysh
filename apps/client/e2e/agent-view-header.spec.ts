import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {workMessages} from './fixtures/agentDesignConversation';

const names=['New agent','Search conversation','Agent view options','Terminal'];
const viewports=[{width:390,height:844},{width:412,height:915},{width:1280,height:850}];

for(const viewport of viewports) {
  test(`the header buttons sit in one tight group at the end of the bar at ${viewport.width} px`,async({page})=>{
    await page.setViewportSize(viewport);
    const agent=await openAgentView(page,{theme:'forest',messages:workMessages,state:'working',activity:'working'});
    const header=agent.locator('header');
    const buttons=header.locator(':scope > button.icon-button');
    await expect(buttons).toHaveCount(names.length);
    // Order and accessible names are unchanged.
    expect(await buttons.evaluateAll(all=>all.map(button=>button.getAttribute('aria-label')))).toEqual(names);
    const boxes=await buttons.evaluateAll(all=>all.map(button=>{
      const rect=button.getBoundingClientRect(),glyph=button.querySelector('svg')!.getBoundingClientRect();
      return {left:rect.left,right:rect.right,width:rect.width,height:rect.height,glyphLeft:glyph.left,glyphRight:glyph.right};
    }));
    for(const box of boxes) {expect(box.width).toBeGreaterThanOrEqual(44);expect(box.height).toBeGreaterThanOrEqual(44);}
    for(let index=1;index<boxes.length;index++) {
      // The touch targets abut (no dead space between them) and the drawn icons are at most 24 px apart.
      expect(boxes[index].left-boxes[index-1].right,`target gap ${index}`).toBeLessThanOrEqual(1);
      expect(boxes[index].glyphLeft-boxes[index-1].glyphRight,`icon gap ${index}`).toBeLessThanOrEqual(24);
      expect(boxes[index].left-boxes[index-1].right,`target overlap ${index}`).toBeGreaterThanOrEqual(0);
    }
    // The group ends at the trailing edge and the page does not scroll sideways.
    expect(viewport.width-boxes.at(-1)!.right).toBeLessThanOrEqual(8);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
    // The title takes the freed width and stays whole.
    const title=await header.locator('.agent-view-heading').boundingBox();
    expect(boxes[0].left-(title!.x+title!.width)).toBeLessThanOrEqual(10);
  });
}
