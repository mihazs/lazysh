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

test('the reported model shares the background-work row and says why it cannot be changed without a live pane',async({page,isMobile})=>{
  const model='reported-'+ 'x'.repeat(49);
  await openAgentWork(page,messages,{session:{model,effort:'high'}});
  const row=page.locator('.agent-status-bar');
  const chip=row.getByRole('button',{name:`Model ${model}, effort high. This view can't type into Claude Code, so the model can't be changed from here. Use a tmux, Zellij or Herdr pane.`});
  for(const width of isMobile?[360,390]:[1280]) {
    const viewport=page.viewportSize()!;
    await page.setViewportSize({...viewport,width});
    const counters=['6 running','1 shell','1 monitor'].map(name=>row.getByRole('button',{name}));
    const buttons=[chip,...counters];
    for(const button of buttons)await expect(button).toBeVisible();
    const boxes=await Promise.all(buttons.map(button=>button.boundingBox()));
    const bar=await row.boundingBox();
    expect(boxes[0]!.width).toBeLessThanOrEqual(bar!.width*.45+1);
    for(const [index,first] of boxes.entries()) {
      expect(first!.width).toBeGreaterThanOrEqual(44);
      expect(first!.height).toBeGreaterThanOrEqual(44);
      for(const next of boxes.slice(index+1)) {
        const overlap=first!.x<next!.x+next!.width && next!.x<first!.x+first!.width
          && first!.y<next!.y+next!.height && next!.y<first!.y+first!.height;
        expect(overlap).toBe(false);
      }
    }
  }
  await chip.click();
  await expect(row.getByRole('status')).toHaveText("This view can't type into Claude Code, so the model can't be changed from here. Use a tmux, Zellij or Herdr pane.");
});

for(const [width,height] of [[390,844],[390,500],[320,480]])
test(`the status chips stay on one row that scrolls sideways at ${width}x${height}`,async({page})=>{
  await page.setViewportSize({width,height});
  await openAgentWork(page,messages,{session:{model:'reported-'+'x'.repeat(49),effort:'high'}});
  const panel=page.getByRole('region',{name:'Background work'});
  const row=page.locator('.agent-status-bar');
  const chips=row.getByRole('button');
  await expect(chips).toHaveCount(4);
  const tops=await chips.evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  const scroll=await row.evaluate(node=>({wide:node.scrollWidth>node.clientWidth,overflowX:getComputedStyle(node).overflowX,wrap:getComputedStyle(node).flexWrap,page:document.documentElement.scrollWidth>document.documentElement.clientWidth}));
  expect(scroll).toEqual({wide:true,overflowX:'auto',wrap:'nowrap',page:false});
  expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(60);
  // The last chip is reached by scrolling the row, not the page.
  await row.evaluate(node=>{node.scrollLeft=node.scrollWidth;});
  expect(await row.evaluate(node=>node.scrollLeft)).toBeGreaterThan(0);
  const last=(await chips.last().boundingBox())!,bar=(await row.boundingBox())!;
  expect(last.x+last.width).toBeLessThanOrEqual(bar.x+bar.width+1);
  // A focused chip scrolls into view, and the list it opens sits under the row, whole.
  await row.evaluate(node=>{node.scrollLeft=0;});
  const monitor=row.getByRole('button',{name:'1 monitor'});
  await monitor.focus();
  expect(await row.evaluate(node=>node.scrollLeft)).toBeGreaterThan(0);
  await monitor.click();
  const list=panel.getByRole('list',{name:'1 monitor'});
  await expect(list).toBeVisible();
  const above=(await row.boundingBox())!,opened=(await list.boundingBox())!;
  expect(opened.y).toBeGreaterThanOrEqual(above.y+above.height-1);
  expect(opened.x).toBeGreaterThanOrEqual(0);
  expect(opened.x+opened.width).toBeLessThanOrEqual(width);
});
