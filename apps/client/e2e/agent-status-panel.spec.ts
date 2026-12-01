import {expect,test} from '@playwright/test';
import {openAgentWork} from './fixtures/agentWorkPage';

const stamp=(seconds:number)=>new Date(Date.now()-seconds*1000).toISOString();
const use=(id:string,name:string,input:object,seconds:number)=>({id:`use-${id}`,role:'assistant',timestamp:stamp(seconds),blocks:[{type:'tool_use',id,name,text:JSON.stringify(input)}]});
const messages=[
  {id:'prompt',role:'user',timestamp:stamp(400),blocks:[{type:'text',text:'Run the release checks'}]},
  use('s1','Bash',{command:'gh run watch 1',description:'Watch CI',run_in_background:true},300),
  use('m1','Monitor',{description:'Wait for tests',command:'tail -f log'},200),
  ...['One','Two','Three','Four'].map((name,index)=>use(`a${index}`,'Agent',{description:`Review ${name}`,subagent_type:'general-purpose',run_in_background:true},100-index)),
];

test('the status panel lists background work compactly and stays inside the viewport',async({page})=>{
  await openAgentWork(page,messages);
  const panel=page.getByRole('region',{name:'Background work'});
  await expect(panel.getByRole('button',{name:'6 running'})).toBeVisible();
  await expect(panel.getByRole('button',{name:'1 shell'})).toBeVisible();
  await expect(panel.getByRole('button',{name:'1 monitor'})).toBeVisible();
  await panel.getByRole('button',{name:'6 running'}).click();
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await panel.getByRole('button',{name:'1 more'}).click();
  await expect(panel.getByRole('listitem')).toHaveCount(4);
  await expect(panel.getByRole('listitem').first()).toContainText('general-purpose');
  await panel.getByRole('button',{name:'1 shell'}).click();
  await expect(panel.getByRole('list',{name:'1 shell'})).toContainText('Watch CI');
  const box=await panel.boundingBox(),viewport=page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x+box!.width).toBeLessThanOrEqual(viewport.width);
});

test('the reported model shares the background-work row and explains read-only access',async({page,isMobile})=>{
  if(isMobile)await page.setViewportSize({width:360,height:844});
  const model='reported-'+ 'x'.repeat(49);
  await openAgentWork(page,messages,{session:{model,effort:'high'}});
  const row=page.locator('.agent-status-bar');
  const chip=row.getByRole('button',{name:`Model ${model}, effort high. Model changes are unavailable in this view.`});
  await expect(chip).toBeVisible();
  await expect(row.getByRole('button',{name:'1 monitor'})).toBeVisible();
  const [box,bar]=await Promise.all([chip.boundingBox(),row.boundingBox()]);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeLessThanOrEqual(bar!.width*.45+1);
  await chip.click();
  await expect(row.getByRole('status')).toHaveText('Model changes are unavailable in this view.');
});
