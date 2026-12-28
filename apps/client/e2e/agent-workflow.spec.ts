import {expect,test,type Page} from '@playwright/test';
import {openAgentWork,sentStops,standInTaskInput} from './fixtures/agentWorkPage';
import {readFileSync} from 'node:fs';
import {failedRun,largeRun} from '../src/test/workflowRuns';

const recordedLarge=JSON.parse(readFileSync(new URL('../../agent/tests/fixtures/claude-killed-159-agents-projection.json',import.meta.url),'utf8'));
const stoppedRun=JSON.parse(readFileSync(new URL('../../agent/tests/fixtures/claude-stopped-projection.json',import.meta.url),'utf8'));

const messages=[
  {id:'p',role:'user',blocks:[{type:'text',text:'Run the review workflow'}]},
  {id:'a',role:'assistant',blocks:[{type:'tool_use',id:'w1',name:'Workflow',text:'{}'}]},
];
const agents=(second:string)=>[
  {agentId:'a1',label:'review:#1',phase:'Review',state:'done',toolCalls:7,tokens:500,last:'No findings',childPath:'/fixture/wf/agent-a1.jsonl'},
  {agentId:'a2',label:'review:#2',phase:'Review',state:second},
  {agentId:'a3',label:'fix:#1',phase:'Fix',state:'running'},
];
const work=(second:string)=>[{id:'w1',kind:'workflow',title:'review-fix',state:'running',events:[],startedAt:new Date().toISOString(),
  workflow:{name:'review-fix',phases:[{title:'Review',state:second==='running'?'running':'done'},{title:'Fix',state:'running'}],agents:agents(second),totals:{agents:3,tokens:900,toolCalls:12}}}];
const children={'/fixture/wf/agent-a1.jsonl':[{id:'c0',role:'user',blocks:[{type:'text',text:'Review PR 1'}]},{id:'c1',role:'assistant',blocks:[{type:'text',text:'Reviewed: no findings.'}]}]};

const badge=(page:Page)=>page.getByRole('button',{name:/workflows?\b/});

test('one badge holds the workflows, opens under the chip row and a tap explores one down to an agent',async({page})=>{
  await openAgentWork(page,messages,{work:work('running')},children);
  const panel=page.getByRole('region',{name:'Background work'});
  const chip=badge(page);
  await expect(chip).toHaveText(/^1 workflow/);
  await expect(chip).toHaveAttribute('aria-expanded','false');
  await expect(page.getByRole('list',{name:'1 workflow'})).toHaveCount(0);
  expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await chip.click();
  const list=panel.getByRole('list',{name:'1 workflow'});
  await expect(list).toContainText('review-fix');
  await expect(list).toContainText(/Running · Review 1 of 2 · 1\/3 agents · \d+:\d\d/);
  const row=(await panel.locator('.agent-status-bar').boundingBox())!,box=(await list.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(row.y+row.height-1);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await list.getByRole('button',{name:/review-fix/}).click();
  await expect(page.getByRole('button',{name:'Back to the conversation'})).toBeVisible();
  await expect(page.getByRole('button',{name:/^Review/})).toHaveAttribute('aria-expanded','true');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.getByRole('button',{name:'Open conversation'}).click();
  await expect(page.getByText('Reviewed: no findings.')).toBeVisible();
  await page.getByRole('button',{name:'Back to the workflow'}).click();
  await expect(page.getByRole('button',{name:/^Review/})).toBeVisible();
  await page.getByRole('button',{name:'Back to the conversation'}).click();
  await expect(chip).toHaveAttribute('aria-expanded','true');
});

test('several workflows share the badge and a launch without details says so',async({page})=>{
  const stamp=(seconds:number)=>new Date(Date.now()-seconds*1000).toISOString();
  const run=(id:string,title:string,seconds:number,extra:object={})=>({id,kind:'workflow',title,state:'running',events:[],startedAt:stamp(seconds),...extra});
  await openAgentWork(page,messages,{work:[run('w1','launch-only',120),run('w2','review-fix',60,work('running')[0])]});
  const panel=page.getByRole('region',{name:'Background work'});
  await expect(badge(page)).toHaveText(/^2 workflows/);
  await badge(page).click();
  const launch=panel.getByRole('listitem').filter({hasText:'launch-only'});
  await expect(launch).toContainText('Started; details are not available yet');
  await expect(launch.getByRole('button')).toHaveCount(0);
  const box=(await launch.boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('the badge and a workflow row work from the keyboard and the row is a 44px target',async({page})=>{
  await openAgentWork(page,messages,{work:work('running')});
  const chip=badge(page);
  await chip.focus();
  await page.keyboard.press('Enter');
  await expect(chip).toHaveAttribute('aria-expanded','true');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:/review-fix/})).toBeFocused();
  expect((await page.getByRole('button',{name:/review-fix/}).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button',{name:'Back to the conversation'})).toBeVisible();
});

test('a workflow counts from its own start, not the session start, and a stopped one keeps its end time',async({page})=>{
  const now=Date.now();
  const ago=(seconds:number)=>new Date(now-seconds*1000).toISOString();
  const live={...work('running')[0],startedAt:ago(90)};
  const halted={...work('running')[0],id:'w2',title:'halted-run',state:'stopped',startedAt:ago(300),endedAt:ago(120),workflow:{...work('running')[0].workflow,name:'halted-run'}};
  await openAgentWork(page,messages,{work:[live,halted]});
  const panel=page.getByRole('region',{name:'Background work'});
  await expect(badge(page)).toContainText(/1:(2\d|3\d|4\d)/);
  await badge(page).click();
  await expect(panel.getByRole('listitem').filter({hasText:'review-fix'})).toContainText(/Running · .* · 1:(3\d|4\d)/);
  await expect(panel.getByRole('listitem').filter({hasText:'halted-run'})).toContainText('Stopped · Review 1 of 2 · 1/3 agents · 3:00');
});

// The badge lists ended runs next to a live one, so a running workflow rides along.
const explore=async(page:Page,workflow:{name?:string},state:string,extra:object={})=>{
  const now=Date.now();
  const live={...work('running')[0],id:'w0',title:'live-run',workflow:{...work('running')[0].workflow,name:'live-run'}};
  await openAgentWork(page,messages,{work:[live,{id:'w1',kind:'workflow',title:'recorded',state,events:[],startedAt:new Date(now-120000).toISOString(),endedAt:new Date(now-30000).toISOString(),workflow,...extra}]});
  await badge(page).click();
  await page.getByRole('region',{name:'Background work'}).getByRole('button',{name:new RegExp(workflow.name!)}).click();
  await expect(page.getByRole('button',{name:'Back to the conversation'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
};

test('a recorded failed run shows its script, arguments, error, retries and the failed agent',async({page})=>{
  await explore(page,failedRun,'failed');
  await expect(page.getByText('review-fix-wf_1.js')).toBeVisible();
  await expect(page.getByText('{"mr":"!360"}')).toBeVisible();
  await page.getByRole('button',{name:/^Fix/}).click();
  await expect(page.getByText('ENOTFOUND api.example.com')).toBeVisible();
  await expect(page.getByText('Attempt 2')).toBeVisible();
});

test('a resumed run shows its run id, its start time of day and the run it continues',async({page})=>{
  await explore(page,failedRun,'failed',{runId:'wf_new-1',resumedFromRunId:'wf_old-1'});
  await expect(page.getByText(/^Run wf_new-1 · Started \d{1,2}:\d\d/)).toBeVisible();
  await expect(page.getByText('Resumed from wf_old-1')).toBeVisible();
});

test('a recorded stopped run lists its phases and its failed agents',async({page})=>{
  await explore(page,stoppedRun,'stopped');
  await expect(page.locator('.agent-workflow-totals')).toContainText('Stopped · 1:30 · 27 agents');
  await expect(page.getByRole('button',{name:/^phase01/})).toBeVisible();
  await page.getByRole('button',{name:'Failed'}).click();
  await expect(page.locator('.agent-status-state[data-state="failed"]').first()).toBeVisible();
});

test('a run of 120 agents stays lazy and still shows its failed agent',async({page})=>{
  await explore(page,largeRun(),'done');
  await page.getByRole('button',{name:/^Scan/}).click();
  await expect(page.getByText(/^scan:#/)).toHaveCount(20);
  await page.getByRole('button',{name:'Show 20 more agents'}).click();
  await expect(page.getByText(/^scan:#/)).toHaveCount(40);
  await page.getByRole('button',{name:'Failed'}).click();
  await expect(page.getByText('report:#77')).toBeVisible();
  await expect(page.getByText('timeout')).toBeVisible();
});

test('a recorded stopped run of 159 agents shows its totals and failed agents inside the viewport',async({page})=>{
  await explore(page,recordedLarge,'stopped');
  await expect(page.locator('.agent-workflow-totals')).toContainText('159 agents · 20 tool calls · 196,772 tokens');
  await page.getByRole('button',{name:'Failed'}).click();
  await expect(page.getByText('redacted agent error').first()).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('a running workflow is stopped from its explorer by a confirmed request to the agent',async({page})=>{
  await openAgentWork(page,messages,{work:[{...work('running')[0],taskId:'wflow1'}]});
  await standInTaskInput(page);
  await badge(page).click();
  await page.getByRole('region',{name:'Background work'}).getByRole('button',{name:/review-fix/}).click();
  await page.getByRole('button',{name:'Stop review-fix'}).click();
  const confirm=page.getByRole('button',{name:'Ask the agent to stop it'});
  const box=(await confirm.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await confirm.click();
  await expect(page.getByRole('status').filter({hasText:'Asked the agent to stop it'})).toBeVisible();
  expect(await sentStops(page)).toEqual(['Stop background task wflow1 with the TaskStop tool, then reply only "stopped".']);
});
