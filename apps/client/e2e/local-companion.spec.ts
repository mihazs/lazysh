import {expect,test,type Page} from '@playwright/test';
import {workspaceControl,openAgentsPreferences} from './fixtures/workspaceControl';
import {calls,openLocal,openTab,tabs} from './fixtures/localCompanion';

test('a local session with the companion shows its Agents board under This device',async({page})=>{
  await openLocal(page,true);
  await expect(page.locator('.security-note')).toContainText('agents, transcripts and usage use this device');
  await (await workspaceControl(page,'Agents')).click();
  const group=page.getByRole('region',{name:'lazysh on This device',exact:true});
  await expect(group).toContainText('Wants to run the tests');
  expect((await calls(page,'agent_snapshot')).every(call=>call.sessionId===tabs[0])).toBe(true);
  expect((await calls(page,'agent_approvals')).length).toBeGreaterThan(0);
});

for(const [source,label] of [['bundled','Bundled'],['managed','Managed copy'],['path','On PATH']])
test(`the Agents setup of a local session names its ${source} companion`,async({page})=>{
  await openLocal(page,true,undefined,source);
  await (await workspaceControl(page,'Agents')).click();
  await openAgentsPreferences(page);
  await expect(page.getByText(`The companion runs on this device, with no SSH install. Source: ${label}.`)).toBeVisible();
});

test('a local target without the companion hides the views and says why',async({page})=>{
  await openLocal(page,false);
  await expect(page.locator('.security-note')).toContainText('need lazysh-agent, which was not found on this device: put it beside the lazysh app, install a managed copy or add it to your PATH');
  await workspaceControl(page,'Dictate');
  for(const name of ['Agents','Transcript','Apple status'])await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>window.companionCalls)).toEqual([]);
});

test('two local tabs on one target poll the companion once and an attention event raises a notification',async({page})=>{
  await openLocal(page,true,{monitoring:true,notifications:true});
  await openTab(page,2);
  const inbox=await openInbox(page);
  await expect(inbox.getByRole('article',{name:'Claude Code'})).toContainText('This device');
  await expect.poll(async()=>(await calls(page,'agent_snapshot')).length).toBeGreaterThan(0);
  await page.evaluate(()=>{window.companionCalls=[];});
  await inbox.getByRole('button',{name:'Refresh inbox',exact:true}).click();
  await expect.poll(async()=>(await calls(page,'agent_snapshot')).length).toBe(1);
  expect(await calls(page,'notify_agent_attention')).toEqual([]);
  await page.evaluate(()=>{window.reportedEvents=2;window.companionCalls=[];});
  await inbox.getByRole('button',{name:'Refresh inbox',exact:true}).click();
  await expect.poll(async()=>(await calls(page,'notify_agent_attention')).length).toBe(1);
  expect((await calls(page,'agent_snapshot')).length).toBe(1);
  expect(tabs).toContain((await calls(page,'notify_agent_attention'))[0].sessionId);
  // The inbox row opens the local session on its Agents page.
  await inbox.getByRole('article',{name:'Claude Code'}).getByRole('button',{name:'Open connected session',exact:true}).click();
  await expect(page.getByRole('region',{name:'Agent activity',exact:true})).toBeVisible();
});

async function openInbox(page:Page) {
  await (await workspaceControl(page,'Open notification inbox')).click();
  const inbox=page.getByRole('region',{name:'Agent inbox',exact:true});
  await expect(inbox).toBeVisible();
  return inbox;
}
