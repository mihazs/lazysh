import {expect,test} from '@playwright/test';
import {agentView,emptyAgent,openSwipeWorkspace,terminal} from './fixtures/swipeHost';
import {closePreferences,openPreferenceCategory,workspaceControl} from './fixtures/workspaceControl';

test('a session opens in the view chosen in Settings, and its own Terminal choice stays after a reload',async({page})=>{
  await openSwipeWorkspace(page);
  await expect(agentView(page)).toHaveCount(0);
  const top=(await terminal(page).boundingBox())!.y;
  await (await workspaceControl(page,'Preferences')).click();
  await openPreferenceCategory(page,'Appearance');
  await page.getByRole('combobox',{name:'Open sessions in',exact:true}).selectOption('agent');
  await closePreferences(page);
  await expect(agentView(page).getByText(emptyAgent)).toBeVisible();

  await page.getByRole('group',{name:'Session view',exact:true}).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(terminal(page)).toHaveCount(1);
  expect((await terminal(page).boundingBox())!.y).toBe(top);
  await page.reload();
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(terminal(page)).toHaveCount(1);
  await expect(agentView(page)).toHaveCount(0);
});
