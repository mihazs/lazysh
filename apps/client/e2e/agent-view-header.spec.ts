import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {workMessages} from './fixtures/agentDesignConversation';

const viewports=[{width:390,height:844},{width:412,height:915},{width:1280,height:850}];

for(const viewport of viewports) {
  test(`the header holds only the options button and the menu rows carry an icon at ${viewport.width} px`,async({page})=>{
    await page.setViewportSize(viewport);
    const agent=await openAgentView(page,{theme:'forest',messages:workMessages,state:'working',activity:'working'});
    const header=agent.locator('header');
    const buttons=header.getByRole('button');
    await expect(buttons).toHaveCount(1);
    const options=buttons.first();
    await expect(options).toHaveAccessibleName('Agent view options');
    const box=(await options.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);expect(box.height).toBeGreaterThanOrEqual(44);
    // The button ends at the trailing edge and the page does not scroll sideways.
    expect(viewport.width-(box.x+box.width)).toBeLessThanOrEqual(8);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
    // The title takes the freed width up to the button.
    const title=(await header.locator('.agent-view-heading').boundingBox())!;
    expect(box.x-(title.x+title.width)).toBeLessThanOrEqual(10);

    await options.click();
    const menu=agent.getByRole('group',{name:'Agent view options'});
    for(const name of ['Search conversation','New agent','Terminal']) {
      const row=menu.getByRole('button',{name,exact:true});
      await expect(row).toBeVisible();
      expect((await row.boundingBox())!.height,`${name} row height`).toBeGreaterThanOrEqual(44);
      await expect(row.locator(':scope > svg')).toBeVisible();
    }
    // Every button of the menu has its icon beside the label, inside the viewport.
    const rows=menu.getByRole('button');
    for(const row of await rows.all())await expect(row.locator(':scope > svg')).toHaveCount(1);
    const bounds=(await menu.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(viewport.width);
  });
}
