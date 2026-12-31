/** WCAG 2.x A/AA scan of the primary screens (issue #20). A browser scan: screen readers and devices are checked by hand. */
import {expect,test,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {designMessages,questionMessages} from './fixtures/agentDesignConversation';
import {openAgentView} from './fixtures/agentViewHost';
import {openApp,openLocalTerminal,type AppTheme} from './fixtures/designApp';
import {workspaceControl} from './fixtures/workspaceControl';

const themes:AppTheme[]=['forest','midnight','paper'];
/** Findings that wait for a design decision in #5781. Only these rules on these elements are tolerated. */
const known:Record<string,RegExp>={
  'target-size':/toolbar-page-dot-/,
};

async function expectAccessible(page:Page,where:string,within?:string) {
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));
  // label-content-name-mismatch is experimental in axe; its findings are part of #5781.
  const axe=new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).disableRules(['label-content-name-mismatch']);
  const {violations}=await (within?axe.include(within):axe).analyze();
  const found=violations.flatMap(violation=>violation.nodes.map(node=>({rule:violation.id,target:node.target.join(' ')})))
    .filter(({rule,target})=>!known[rule]?.test(target));
  expect.soft(found,where).toEqual([]);
}

for(const theme of themes)test(`${theme} connections, host editor and terminal pass the WCAG scan`,async({page},testInfo)=>{
  const phone=testInfo.project.name==='phone';
  await openApp(page,theme);
  await expectAccessible(page,'start');
  if(phone)await page.getByRole('button',{name:'Open hosts',exact:true}).click();
  await page.getByRole('button',{name:'Add a host',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Add a host',exact:true});
  await editor.locator('details:not([open]) > summary').evaluateAll(nodes=>nodes.forEach(node=>(node as HTMLElement).click()));
  await expectAccessible(page,'host editor');
  await editor.getByRole('button',{name:'Close Add a host',exact:true}).click();
  // The phone's host list is still open behind the closed editor.
  await openLocalTerminal(page,phone && !await page.getByRole('button',{name:'Open local terminal',exact:true}).isVisible());
  await expectAccessible(page,'terminal');
  // The phone hides the strip while there is one session.
  if(!phone)await expect(page.getByRole('tablist',{name:'Terminal connections'})).toMatchAriaSnapshot(`
    - tablist "Terminal connections":
      - /children: equal
      - tab "Local terminal" [selected]
  `);
  await page.getByRole('button',{name:'Switch terminal session',exact:true}).click();
  await expectAccessible(page,'session switcher');
  await page.keyboard.press('Escape');
  if(phone){
    await page.getByRole('button',{name:'Workspace tools',exact:true}).click();
    await expectAccessible(page,'workspace tools');
  }
});

for(const theme of themes)test(`${theme} every Preferences page passes the WCAG scan`,async({page})=>{
  // One scan per page, about twenty pages.
  test.slow();
  await openApp(page,theme);
  const navigation=page.locator('.settings-navigation');
  const back=navigation.getByRole('button',{name:'Back',exact:true});
  const open=async()=>(await workspaceControl(page,'Preferences')).click();
  await open();
  await expectAccessible(page,'preferences');
  const targets=await navigation.locator('button[data-settings-target]:visible:not([aria-disabled])').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-settings-target')!));
  expect(targets).toContain('appearance');
  for(const target of targets){
    await navigation.locator(`button[data-settings-target="${target}"]:visible`).click();
    await navigation.locator('[data-settings-page]:visible details:not([open]) > summary').evaluateAll(nodes=>nodes.forEach(node=>(node as HTMLElement).click()));
    // The chrome behind the settings is scanned by the test above.
    if(await back.isVisible()){
      await expectAccessible(page,`preferences ${target}`,'.settings-navigation');
      await back.click();
    } else {
      // Some rows leave Preferences for their own view: scan all of it, then start over.
      await expectAccessible(page,target);
      await page.goto('/');
      await open();
    }
  }
});

for(const theme of themes)test(`${theme} Agent view conversation and question pass the WCAG scan`,async({page})=>{
  const agent=await openAgentView(page,{theme,messages:[...designMessages,...questionMessages],state:'needs_attention'});
  await expect(agent.locator('.agent-turn').first()).toBeVisible();
  await expectAccessible(page,'agent view');
});
