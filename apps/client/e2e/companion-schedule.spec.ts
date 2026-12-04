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

test('a stale schedule keeps the draft and retries with the host revision',async({page})=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(async()=>{const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');window.agentBoard=mountAgentBoard({key:'stale-schedule',label:'Host'},true);});
  await openAgentSetup(page);
  const root=page.locator('.agent-board-fixture');
  await root.getByLabel('Check interval (hours)').fill('6');
  await page.evaluate(()=>window.agentBoard.setSchedule({revision:3,channel:'prerelease'}));
  await root.getByRole('button',{name:'Save schedule'}).click();
  await expect(root.getByRole('alert')).toContainText('Review your draft');
  await expect(root.getByLabel('Check interval (hours)')).toHaveValue('6');
  await expect(root.getByLabel('Release channel')).toHaveValue('prerelease');
  await root.getByRole('button',{name:'Save schedule'}).click();
  await expect(root.getByText('Schedule saved.')).toBeVisible();
  const calls=await page.evaluate(()=>window.agentBoard.calls.filter(call=>call.command==='update_companion_schedule'));
  expect(calls).toHaveLength(2);
  expect(calls[1].args).toMatchObject({change:{expectedRevision:3,intervalHours:6}});
});

test('unavailable timers hide controls and failed operations report the error',async({page})=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(async()=>{const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');window.agentBoard=mountAgentBoard({key:'unsupported-timer',label:'Host'},true);window.agentBoard.setSchedule({timer:{kind:'none',supported:false,installed:false,enabled:false,drift:false}});});
  await openAgentSetup(page);
  const root=page.locator('.agent-board-fixture');
  await expect(root.getByText('A scheduled timer is unavailable on this host.')).toBeVisible();
  await expect(root.getByRole('button',{name:'Enable scheduled timer'})).toHaveCount(0);
  await page.evaluate(()=>window.agentBoard.dispose());
  await page.evaluate(async()=>{const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');window.agentBoard=mountAgentBoard({key:'failed-timer',label:'Host'},true);window.agentBoard.failNextTimer();});
  await openAgentSetup(page);
  await root.getByRole('button',{name:'Enable scheduled timer'}).click();
  await expect(root.getByRole('alert')).toContainText('Timer operation failed');
  await expect(root.getByText('Timer state confirmed.')).toHaveCount(0);
});
