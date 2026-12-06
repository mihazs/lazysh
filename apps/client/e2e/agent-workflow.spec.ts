import {expect,test} from '@playwright/test';
import {openAgentWork} from './fixtures/agentWorkPage';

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

test('a workflow is a live tree that updates in place and opens an agent',async({page})=>{
  await openAgentWork(page,messages,{work:work('running')},children);
  await page.getByRole('region',{name:'Background work'}).getByRole('button',{name:/running/}).click();
  const tree=page.getByRole('region',{name:'Workflow review-fix'});
  await expect(tree).toContainText('3 agents · 12 tool calls · 900 tokens');
  await expect(tree.getByText('review:#2')).toBeVisible();
  const box=(await tree.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await tree.getByRole('button',{name:'Open conversation'}).click();
  await expect(page.getByText('Reviewed: no findings.')).toBeVisible();
  await page.getByRole('button',{name:'Back to the conversation'}).click();
  await expect(page.getByText('Reviewed: no findings.')).toHaveCount(0);
  await expect(tree.getByText('review:#1')).toBeVisible();
});

test('several workflows run side by side and a launch without details says so',async({page})=>{
  const stamp=(seconds:number)=>new Date(Date.now()-seconds*1000).toISOString();
  const run=(id:string,title:string,seconds:number,extra:object={})=>({id,kind:'workflow',title,state:'running',events:[],startedAt:stamp(seconds),...extra});
  await openAgentWork(page,messages,{work:[run('w1','launch-only',120),run('w2','review-fix',60,work('running')[0])]});
  const panel=page.getByRole('region',{name:'Background work'});
  await panel.getByRole('button',{name:'2 running'}).click();
  await expect(panel.getByRole('region',{name:'Workflow review-fix'})).toBeVisible();
  const launch=panel.getByRole('listitem').filter({hasText:'launch-only'});
  await expect(launch).toContainText('Started; details are not available yet');
  const box=(await launch.boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('the progress strip is visible without the list, opens the explorer and returns from an agent to it',async({page})=>{
  await openAgentWork(page,messages,{work:work('running')},children);
  const strip=page.getByRole('button',{name:/review-fix/});
  await expect(strip).toBeVisible();
  await expect(page.getByRole('progressbar',{name:'Workflow review-fix progress'})).toHaveAttribute('aria-valuenow','1');
  const box=(await strip.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await strip.click();
  const explorer=page.getByRole('button',{name:'Back to the conversation'});
  await expect(explorer).toBeVisible();
  await expect(page.getByRole('button',{name:/^Review/})).toHaveAttribute('aria-expanded','true');
  await expect(page.getByRole('button',{name:/^Fix/})).toHaveAttribute('aria-expanded','true');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.getByRole('button',{name:'Open conversation'}).click();
  await expect(page.getByText('Reviewed: no findings.')).toBeVisible();
  await page.getByRole('button',{name:'Back to the workflow'}).click();
  await expect(page.getByRole('button',{name:/^Review/})).toBeVisible();
  await explorer.click();
  await expect(strip).toBeVisible();
});

test('the strip keeps its height and place when the viewport shrinks for the keyboard',async({page})=>{
  await openAgentWork(page,messages,{work:work('running')});
  const strip=page.getByRole('button',{name:/review-fix/});
  const before=(await strip.boundingBox())!;
  const size=page.viewportSize()!;
  await page.setViewportSize({width:size.width,height:Math.round(size.height*0.6)});
  const after=(await strip.boundingBox())!;
  expect(after.height).toBe(before.height);
  expect(after.width).toBe(before.width);
});

test('a workflow counts from its own start, not the session start, and a stopped one keeps its end time',async({page})=>{
  const ago=(seconds:number)=>new Date(Date.now()-seconds*1000).toISOString();
  const live={...work('running')[0],startedAt:ago(90)};
  const halted={...work('running')[0],id:'w2',title:'halted-run',state:'stopped',startedAt:ago(300),endedAt:ago(120),workflow:{...work('running')[0].workflow,name:'halted-run'}};
  await openAgentWork(page,messages,{work:[live,halted]});
  const panel=page.getByRole('region',{name:'Background work'});
  await panel.getByRole('button',{name:/running/}).click();
  await expect(panel.getByRole('region',{name:'Workflow review-fix'}).locator('h5')).toContainText(/Running 1:(3\d|4\d)/);
  await expect(panel.getByRole('region',{name:'Workflow halted-run'}).locator('h5')).toContainText('Stopped 3:00');
});
