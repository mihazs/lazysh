import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';
import {openAgentSetup} from './fixtures/workspaceControl';
import type {mountAgentBoard} from './fixtures/AgentBoardHarness';
declare global {interface Window {agentBoard:ReturnType<typeof mountAgentBoard>;}}
for(const locale of ['en','pt-BR','es'])test(`${locale} schedule controls fit and save on the selected host`,async({page},info)=>{
  if(info.project.name==='phone')await page.setViewportSize({width:360,height:800});
  await openLocalizedApp(page,locale);
  await page.evaluate(async()=>{const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');window.agentBoard=mountAgentBoard({key:'schedule-host',label:'Host'},true);});
  await openAgentSetup(page);
  const labels=await page.evaluate(async()=>{const {t}=await import('/src/i18n/core.ts');return {interval:t('companionScheduleInterval'),save:t('companionScheduleSave'),saved:t('companionScheduleSaved'),enable:t('companionTimerEnable'),confirmed:t('companionTimerSaved')};});
  const root=page.locator('.agent-board-fixture');await root.getByLabel(labels.interval).fill('6');await root.getByRole('button',{name:labels.save}).click();await expect(root.getByText(labels.saved)).toBeVisible();
  await root.getByRole('button',{name:labels.enable,exact:true}).click();await expect(root.getByText(labels.confirmed)).toBeVisible();
  expect(await root.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  const calls=await page.evaluate(()=>window.agentBoard.calls);expect(calls.find(call=>call.command==='update_companion_schedule')?.args).toMatchObject({change:{expectedRevision:2,intervalHours:6}});
});
