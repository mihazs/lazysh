import {expect,test,type Page} from '@playwright/test';
import {workspaceControl,openAgentsPreferences,openAgentSetup} from './fixtures/workspaceControl';
import {openLocal} from './fixtures/localCompanion';
import {openPolicyBoard} from './fixtures/policyBoard';

/** What a settings row looks like, read from the browser: where it sits and how it is painted. */
const rowLook=(page:Page,name:string)=>page.getByRole('checkbox',{name,exact:true}).evaluate(box=>{
  const row=box.closest('label')!.getBoundingClientRect(),switchBox=box.getBoundingClientRect(),style=getComputedStyle(box.closest('label')!);
  return {left:Math.round(row.left),right:Math.round(row.right),switchWidth:Math.round(switchBox.width),switchOnRight:switchBox.left>row.left+row.width/2,textAlign:style.textAlign,direction:style.flexDirection,radius:style.borderTopLeftRadius,background:style.backgroundColor};
});

test('the Agents preferences page uses the same switch rows, group titles and spacing as Appearance',async({page})=>{
  await openLocal(page,true);
  await (await workspaceControl(page,'Agents')).click();
  await page.getByRole('button',{name:'Return to terminal',exact:true}).click().catch(()=>{});
  await (await workspaceControl(page,'Preferences')).click();
  await page.locator('.settings-navigation button[data-settings-target="appearance"]').click();
  const reference=await rowLook(page,'Show the action bar on phones');
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.locator('.settings-navigation button[data-settings-target="agents"]').click();
  const dialog=page.getByRole('dialog',{name:'Preferences',exact:true});
  for(const name of ['Keep display awake while this board is open','Transcript discovery','Recorded usage inspection','Device tools']) {
    expect(await rowLook(page,name),name).toEqual(reference);
  }
  // Group titles match the other pages: small, muted, uppercase.
  const titles=await dialog.locator('[data-settings-page="agents"] .settings-group-title, [data-settings-page="agents"] fieldset > legend').evaluateAll(nodes=>nodes.map(node=>({text:node.textContent,transform:getComputedStyle(node).textTransform,left:Math.round(node.getBoundingClientRect().left)})));
  expect(titles.length).toBeGreaterThan(1);
  for(const title of titles)expect(title.transform,title.text??'').toBe('uppercase');
  // Nothing spills sideways and no native checkbox shows through: every switch is the 50px platform switch.
  expect(await dialog.locator('.dialog-content').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  expect(await dialog.locator('[data-settings-page="agents"] input[type="checkbox"]').evaluateAll(boxes=>boxes.map(box=>Math.round(box.getBoundingClientRect().width)))).not.toContain(20);
  // Setup rows are iconed disclosure rows, and the copy per row stays short.
  await expect(dialog.locator('[data-settings-page="agents"] details > summary > .settings-icon[aria-hidden="true"]')).toHaveCount(1);
  const notes=await dialog.locator('[data-settings-page="agents"] p').allTextContents();
  for(const note of notes)expect(note.length,note).toBeLessThanOrEqual(220);
});

test('the companion update policy is a left-aligned segmented control, not centred radio buttons',async({page},testInfo)=>{
  if(testInfo.project.name==='phone')await page.setViewportSize({width:360,height:800});
  await openPolicyBoard(page,'en','notify');
  await openAgentSetup(page);
  const group=page.locator('.agent-board-fixture').getByRole('group',{name:'Companion updates',exact:true});
  const labels=group.locator('.cursor-picker label');
  await expect(labels).toHaveCount(3);
  const boxes=await labels.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect()).map(box=>({left:box.left,top:Math.round(box.top),width:box.width})));
  expect(new Set(boxes.map(box=>box.top)).size).toBe(1);
  expect(boxes[0].left).toBeLessThan(boxes[1].left);
  expect(boxes[1].left).toBeLessThan(boxes[2].left);
  expect(Math.min(...boxes.map(box=>box.width))).toBeGreaterThan(60);
  await expect(group.getByRole('radio',{name:'Only tell me',exact:true})).toBeChecked();
  await group.getByRole('radio',{name:'Never',exact:true}).check({force:true});
  await expect(group.getByRole('radio',{name:'Never',exact:true})).toBeChecked();
});
