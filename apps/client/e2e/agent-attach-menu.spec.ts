import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {setKeyboard} from './fixtures/softKeyboard';
import {designMessages} from './fixtures/agentDesignConversation';

const boxOf=async(locator:Locator)=>(await locator.boundingBox())!;
const sizes=[
  {name:'phone 390x844',viewport:{width:390,height:844},keyboard:false,phone:true},
  {name:'phone 390x500 with the keyboard up',viewport:{width:390,height:500},keyboard:true,phone:true},
  {name:'small phone 320x480',viewport:{width:320,height:480},keyboard:false,phone:true},
  {name:'desktop',viewport:{width:1280,height:850},keyboard:false,phone:false},
];

for(const size of sizes) {
  test.describe(`the paperclip menu on a ${size.name}`,()=>{
    test.use({viewport:size.viewport,isMobile:size.phone,hasTouch:size.phone});

    async function ready(page:Page) {
      const agent=await openAgentView(page,{messages:designMessages,state:'working'});
      const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
      if(size.keyboard) {await field.focus();await setKeyboard(page,true);}
      return {agent,field,clip:agent.getByRole('button',{name:'Add attachment'}),composer:agent.getByRole('region',{name:'Message composer'})};
    }

    test('opens right above the clip inside the screen without moving the composer, and gives focus back on Escape',async({page})=>{
      const {agent,clip,composer}=await ready(page);
      await expect(clip).toHaveAttribute('aria-haspopup','menu');await expect(clip).toHaveAttribute('aria-expanded','false');
      const before={composer:await boxOf(composer),clip:await boxOf(clip),timeline:await boxOf(agent.locator('.chat-messages'))};
      await clip.click();
      const menu=agent.getByRole('menu',{name:'Add attachment'});
      await expect(menu).toBeVisible();await expect(clip).toHaveAttribute('aria-expanded','true');
      await expect(menu.getByRole('menuitem')).toHaveText(['Choose file','Photo or camera','Paste clipboard image','Upload options']);
      await expect(menu.getByRole('menuitem').first()).toBeFocused();
      const pop=agent.locator('.agent-attach-pop');
      await pop.evaluate(node=>Promise.all(node.getAnimations().map(animation=>animation.finished)));
      const box=await boxOf(pop),at=await boxOf(clip),view=page.viewportSize()!;
      // Inside the screen, and pinned to the clip: the clip's centre lies under the menu and the gap is only the arrow.
      expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x+box.width).toBeLessThanOrEqual(view.width);expect(box.y+box.height).toBeLessThanOrEqual(view.height);
      expect(at.x+at.width/2).toBeGreaterThanOrEqual(box.x);expect(at.x+at.width/2).toBeLessThanOrEqual(box.x+box.width);
      const gap=box.y+box.height<=at.y?at.y-(box.y+box.height):box.y-(at.y+at.height);
      expect(gap).toBeGreaterThanOrEqual(0);expect(gap).toBeLessThanOrEqual(16);
      for(const row of await menu.getByRole('menuitem').all())expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
      // It is drawn over the page: nothing around it reflows.
      expect(await boxOf(composer)).toEqual(before.composer);expect(await boxOf(clip)).toEqual(before.clip);expect(await boxOf(agent.locator('.chat-messages'))).toEqual(before.timeline);
      // Arrow keys move through the rows; Escape closes it and the clip has the focus again.
      await page.keyboard.press('ArrowDown');await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
      await page.keyboard.press('End');await expect(menu.getByRole('menuitem').last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);await expect(clip).toBeFocused();await expect(clip).toHaveAttribute('aria-expanded','false');
      expect(await boxOf(composer)).toEqual(before.composer);
    });

    test('the file and photo rows open the device pickers, and a press outside closes the menu',async({page})=>{
      const {agent,clip}=await ready(page);
      const menu=agent.getByRole('menu',{name:'Add attachment'});
      await clip.click();
      const [file]=await Promise.all([page.waitForEvent('filechooser'),menu.getByRole('menuitem',{name:'Choose file'}).click()]);
      expect(file.isMultiple()).toBe(true);
      await expect(menu).toHaveCount(0);
      await clip.click();
      const [photo]=await Promise.all([page.waitForEvent('filechooser'),menu.getByRole('menuitem',{name:'Photo or camera'}).click()]);
      expect(photo.isMultiple()).toBe(false);
      await clip.click();await expect(menu).toBeVisible();
      await agent.locator('.chat-messages').click({position:{x:4,y:4}});
      await expect(menu).toHaveCount(0);
    });
  });
}
