import {expect,test} from '@playwright/test';
import {openAgentWork,openWorkList} from './fixtures/agentWorkPage';

const card=(id:string,name:string,input:object,text:string)=>({id,role:'assistant',blocks:[{type:'tool_use',id,name,text:JSON.stringify(input)},{type:'tool_result',id,text}]});
const messages=[
  {id:'q',role:'user',blocks:[{type:'text',text:'Review the change with sub-agents'}]},
  card('s1','spawn_agent',{agent:'/root/auth_review',model:'gpt-test'},'Started'),
  card('s2','spawn_agent',{agent:'/root/closure_review',model:'gpt-test'},'Started'),
  card('w1','wait_agent',{},''),
  {id:'end',role:'assistant',blocks:[{type:'text',text:'Waiting for the reviewers'}]}];
const child='/home/user/.codex/sessions/2026/01/02/rollout-2026-01-02T03-00-03-22222222-2222-4222-8222-222222222222.jsonl';
const work=[
  {id:'22222222-2222-4222-8222-222222222222',kind:'agent',title:'auth_review',subtitle:'Bacon (reviewer)',state:'running',startedAt:new Date().toISOString(),events:[],childPath:child},
  {id:'44444444-4444-4444-8444-444444444444',kind:'agent',title:'closure_review',subtitle:'Hume',state:'stopped',startedAt:new Date(Date.now()-60_000).toISOString(),endedAt:new Date().toISOString(),events:[]},
  {id:'66666666-6666-4666-8666-666666666666',kind:'agent',title:'no_file_yet',state:'done',startedAt:new Date(Date.now()-90_000).toISOString(),endedAt:new Date().toISOString(),events:[]}];
const children={[child]:[
  {id:'c0',role:'assistant',blocks:[{type:'text',text:'No auth issue found in the diff.'}]}]};

test('Codex sub-agent cards, rows with nickname and state, and a read-only child conversation with Back',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex');
  await page.locator('.agent-turn-activity > summary').click();
  await expect(page.locator('.agent-tool').filter({hasText:'spawn_agent'})).toHaveCount(2);
  await expect(page.locator('.agent-tool').filter({hasText:'/root/auth_review'})).toBeVisible();

  const panel=await openWorkList(page);
  const rows=panel.locator('.agent-status-tree > li');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('auth_review');
  await expect(rows.nth(0)).toContainText('Bacon (reviewer)');
  await expect(rows.nth(1)).toContainText('Stopped');
  // Only a sub-agent whose own rollout was found can be opened.
  await expect(panel.getByRole('button',{name:'Open conversation'})).toHaveCount(1);

  await panel.getByRole('button',{name:'Open conversation'}).click();
  await expect(page.getByText('No auth issue found in the diff.')).toBeVisible();
  await expect(page.locator('.agent-child > header')).toContainText('auth_review');
  // The rollout is read with the Codex reader, by its own path, and the panel takes no input.
  expect(await page.evaluate(()=>window.agentReads.filter(read=>read.path).map(read=>read.agent))).toContain('codex');
  expect(await page.evaluate(()=>window.agentReads.some(read=>read.path&&read.agent==='claude'))).toBe(false);
  await expect(page.locator('.agent-child').getByRole('textbox')).toHaveCount(0);
  const box=(await page.locator('.agent-child > header').boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole('button',{name:'Back to the conversation'}).click();
  await expect(page.getByText('No auth issue found in the diff.')).toHaveCount(0);
  await expect(page.getByText('Waiting for the reviewers')).toBeVisible();
});

test('a sub-agent row offers Open in terminal, shows the terminal once it switched and says why when it did not',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex',true);
  const panel=await openWorkList(page);
  // Every row of the tree is a thread of the session, so each can be shown in the terminal.
  const enter=panel.getByRole('button',{name:'Open in terminal'});
  await expect(enter).toHaveCount(3);
  await page.evaluate(()=>{window.enterReply='pane_busy';});
  await enter.first().click();
  await expect(panel.getByRole('status')).toContainText('Clear what is typed in the terminal');
  expect(await page.evaluate(()=>window.terminalShown??0)).toBe(0);
  // The button stays inside the viewport beside its row, and the note wraps instead of widening the panel.
  const box=(await enter.first().boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await page.evaluate(()=>{window.enterReply=undefined;});
  await enter.first().click();
  await expect.poll(()=>page.evaluate(()=>window.terminalShown)).toBe(1);
  expect(await page.evaluate(()=>window.enterThreads)).toEqual(['22222222-2222-4222-8222-222222222222','22222222-2222-4222-8222-222222222222']);
});

test('no row offers Open in terminal when the view cannot drive the terminal',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex');
  const panel=await openWorkList(page);
  await expect(panel.getByRole('button',{name:'Open conversation'})).toHaveCount(1);
  await expect(panel.getByRole('button',{name:'Open in terminal'})).toHaveCount(0);
});
