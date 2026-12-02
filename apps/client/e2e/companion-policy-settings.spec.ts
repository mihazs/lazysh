import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';
import {openAgentSetup} from './fixtures/workspaceControl';
import type {mountAgentBoard} from './fixtures/AgentBoardHarness';
import {agentBoardSession} from '../src/test/agentBoardData';
declare global {interface Window {agentBoard:ReturnType<typeof mountAgentBoard>;}}

for(const locale of ['en','pt-BR','es'])test(`${locale} host companion policy saves with both host revisions`,async({page},testInfo)=>{
  if(testInfo.project.name==='phone')await page.setViewportSize({width:360,height:800});
  await openLocalizedApp(page,locale);
  await page.evaluate(async()=>{
    const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');
    window.agentBoard=mountAgentBoard();
    window.agentBoard.setCompanionSettings({schemaVersion:1,revision:7,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true,autoUpdate:{revision:2,policy:'notify'}});
  });
  await openAgentSetup(page);
  const root=page.locator('.agent-board-fixture');
  const labels=await page.evaluate(async()=>{const {t}=await import('/src/i18n/core.ts');return {group:t('companionAutoUpdate'),notify:t('companionAutoUpdateNotify'),off:t('companionAutoUpdateOff'),save:t('companionSave'),saved:t('companionSaved')};});
  const group=root.getByRole('group',{name:labels.group,exact:true});
  await expect(group.getByRole('radio',{name:labels.notify,exact:true})).toBeChecked();
  await group.getByRole('radio',{name:labels.off,exact:true}).check();
  await root.getByRole('button',{name:labels.save,exact:true}).click();
  await expect(root.getByText(labels.saved,{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.agentBoard.calls.filter(call=>call.command==='update_companion_settings').map(call=>call.args))).toEqual([{sessionId:agentBoardSession,settings:{expectedRevision:7,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true,autoUpdate:{expectedRevision:2,policy:'off'}}}]);
  await group.scrollIntoViewIfNeeded();
  const width=await group.evaluate(node=>({left:node.getBoundingClientRect().left,right:node.getBoundingClientRect().right,scroll:node.scrollWidth,client:node.clientWidth}));
  expect(width.left).toBeGreaterThanOrEqual(0);expect(width.right).toBeLessThanOrEqual(page.viewportSize()!.width);expect(width.scroll).toBeLessThanOrEqual(width.client);
});

test('a stale policy update asks for a refresh before using the host’s new revision',async({page})=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(async()=>{
    const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');
    window.agentBoard=mountAgentBoard();
    window.agentBoard.setCompanionSettings({schemaVersion:1,revision:7,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true,autoUpdate:{revision:2,policy:'install'}});
  });
  await openAgentSetup(page);
  const root=page.locator('.agent-board-fixture');
  await root.getByRole('radio',{name:'Never',exact:true}).check();
  await page.evaluate(()=>{
    window.agentBoard.setCompanionSettings({schemaVersion:1,revision:8,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true,autoUpdate:{revision:3,policy:'notify'}});
    window.agentBoard.failNextCompanionSave();
  });
  await root.getByRole('button',{name:'Save host settings',exact:true}).click();
  await expect(root.getByRole('alert')).toContainText('Refresh host settings before retrying');
  await expect(root.getByRole('button',{name:'Save host settings',exact:true})).toHaveCount(0);
  await root.getByRole('button',{name:'Refresh host settings',exact:true}).click();
  await expect(root.getByRole('radio',{name:'Only tell me',exact:true})).toBeChecked();
  await root.getByRole('radio',{name:'Never',exact:true}).check();
  await root.getByRole('button',{name:'Save host settings',exact:true}).click();
  await expect(root.getByText('Host settings saved for new operations.',{exact:true})).toBeVisible();
  const calls=await page.evaluate(()=>window.agentBoard.calls.filter(call=>call.command==='update_companion_settings').map(call=>call.args));
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({sessionId:agentBoardSession,settings:{expectedRevision:8,autoUpdate:{expectedRevision:3,policy:'off'}}});
});
