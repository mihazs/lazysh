import type {Page} from '@playwright/test';

/** Opens the shortcut palette from its header button, or on a phone from the bottom menu, which the top bar reaches through Workspace tools. */
export async function openShortcutPalette(page:Page) {
  if((page.viewportSize()?.width??Infinity)>600)return page.getByRole('button',{name:'Shortcut palette',exact:true}).click();
  const menu=page.getByRole('button',{name:'Open bottom menu',exact:true});
  if(!await menu.isVisible())await page.getByRole('button',{name:'Workspace tools',exact:true}).click();
  await menu.click();
  await page.getByRole('group',{name:'Bottom menu',exact:true}).getByRole('button',{name:'Shortcut palette',exact:true}).click();
}
