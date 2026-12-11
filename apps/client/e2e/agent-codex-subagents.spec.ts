import {expect,test} from '@playwright/test';
import {openAgentWork,openWorkList} from './fixtures/agentWorkPage';

const line=(id:string,kind:string,text:string,detail?:string)=>({id,role:'event',blocks:[],event:{kind,text,...(detail&&{detail})}});
const messages=[
  {id:'q',role:'user',blocks:[{type:'text',text:'Review the change with sub-agents'}]},
  line('s1','subAgentStarted','Bacon (reviewer) \u00b7 /root/auth_review','gpt-test \u00b7 medium'),
  line('s2','subAgentStarted','/root/closure_review'),
  {id:'cmd',role:'assistant',blocks:[{type:'tool_use',id:'cmd',name:'command',text:'git diff'},{type:'tool_result',id:'cmd',text:'ok'}]},
  line('m1','subAgentSaid','/root/closure_review'),
  line('w1','subAgentWaited','Wait completed.'),
  line('a1','subAgentAnswered','Bacon (reviewer) \u00b7 /root/auth_review','The auth module looks clean.\nSecond line'),
  {id:'end',role:'assistant',blocks:[{type:'text',text:'Waiting for the reviewers'}]}];
const child='/home/user/.codex/sessions/2026/01/02/rollout-2026-01-02T03-00-03-22222222-2222-4222-8222-222222222222.jsonl';
const work=[
  {id:'22222222-2222-4222-8222-222222222222',kind:'agent',title:'auth_review',subtitle:'Bacon (reviewer)',state:'running',startedAt:new Date().toISOString(),events:[],childPath:child},
  {id:'44444444-4444-4444-8444-444444444444',kind:'agent',title:'closure_review',subtitle:'Hume',state:'stopped',startedAt:new Date(Date.now()-60_000).toISOString(),endedAt:new Date().toISOString(),events:[]},
  {id:'66666666-6666-4666-8666-666666666666',kind:'agent',title:'no_file_yet',state:'done',startedAt:new Date(Date.now()-90_000).toISOString(),endedAt:new Date().toISOString(),events:[]}];
const children={[child]:[
  {id:'c0',role:'assistant',blocks:[{type:'text',text:'No auth issue found in the diff.'}]}]};

test('Codex sub-agent lines stay visible in their turn, with the answer one tap away',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex');
  const lines=page.locator('.agent-event');
  // Nothing is opened: the lines are not inside a fold, and they do not split the turn.
  await expect(lines).toHaveCount(5);
  await expect(page.locator('.agent-turn')).toHaveCount(1);
  await expect(page.locator('.agent-turn-activity .agent-event')).toHaveCount(0);
  await expect(page.locator('.agent-turn-activity')).toHaveCount(1);
  await expect(lines.filter({hasText:'Sub-agent started'})).toHaveCount(2);
  await expect(lines.filter({hasText:'Bacon (reviewer) \u00b7 /root/auth_review'}).first()).toBeVisible();
  await expect(lines.filter({hasText:'Message from sub-agent'})).toContainText('/root/closure_review');
  await expect(lines.filter({hasText:'Waited for sub-agents'})).toContainText('Wait completed.');
  const answer=lines.filter({hasText:'Sub-agent answered'});
  await expect(answer.getByText('The auth module looks clean.')).toBeHidden();
  await answer.locator('summary').click();
  await expect(answer.getByText('The auth module looks clean.')).toBeVisible();
  for(const element of await lines.all()){
    const box=(await element.boundingBox())!;
    expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});

test('Codex sub-agent rows with nickname and state, and a read-only child conversation with Back',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex');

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
  await expect(page.getByText('Recorded sub-agent conversation · Read-only',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.terminalShown??0)).toBe(0);
  const box=(await page.locator('.agent-child > header').boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole('button',{name:'Back to the conversation'}).click();
  await expect(page.getByText('No auth issue found in the diff.')).toHaveCount(0);
  await expect(page.getByText('Waiting for the reviewers')).toBeVisible();
});

test('unlinked sub-agent rows expose an in-place native availability note with no Terminal action',async({page})=>{
  await openAgentWork(page,messages,{work},children,'codex');
  const panel=await openWorkList(page);
  await expect(panel.getByRole('button',{name:'Open in terminal'})).toHaveCount(0);
  const pending=panel.getByText('Conversation not available yet.',{exact:true});
  await expect(pending).toHaveCount(2);
  const box=(await pending.first().boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await page.evaluate(()=>window.terminalShown??0)).toBe(0);
});

test('no native reader or Terminal handoff is offered without any verified child rollout',async({page})=>{
  await openAgentWork(page,messages,{work:work.map(({childPath,...row})=>row)},children,'codex');
  const panel=await openWorkList(page);
  await expect(panel.getByText('Conversation not available yet.',{exact:true})).toHaveCount(3);
  await expect(panel.getByRole('button',{name:'Open conversation'})).toHaveCount(0);
  await expect(panel.getByRole('button',{name:'Open in terminal'})).toHaveCount(0);
  expect(await page.evaluate(()=>window.terminalShown??0)).toBe(0);
});
