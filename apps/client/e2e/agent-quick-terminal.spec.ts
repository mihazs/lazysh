import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {setKeyboard} from './fixtures/softKeyboard';

const messages=[{id:'p1',role:'user',blocks:[{type:'text',text:'Explain the build'}]},{id:'a1',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}]}];

test('runs one command in a new tab of the attached multiplexer, with progress, without touching the draft or the layout above it',async({page})=>{
  const agent=await openAgentView(page,{messages,state:'working'});
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await draft.fill('Keep this draft');
  const paperclip=agent.getByRole('button',{name:'Add attachment'}),terminal=agent.getByRole('button',{name:'Run a command in a new terminal tab'});
  const [clip,tab]=[(await paperclip.boundingBox())!,(await terminal.boundingBox())!];
  expect(tab.width).toBeGreaterThanOrEqual(44);
  expect(Math.abs(tab.y-clip.y)).toBeLessThanOrEqual(1);
  const header=(await agent.locator('header').boundingBox())!;

  await terminal.click();
  const command=agent.getByRole('textbox',{name:'Command'});
  await expect(command).toBeFocused();
  await expect(agent.getByRole('button',{name:'Run in new tab'})).toBeDisabled();
  expect((await agent.locator('header').boundingBox())!.y).toBe(header.y);
  await command.fill('npm test');
  await agent.getByRole('button',{name:'Run in new tab'}).click();
  await expect(agent.getByRole('status').filter({hasText:'Starting npm in a new tab'})).toBeVisible();
  await expect(agent.getByRole('button',{name:'Run in new tab'})).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.tabCalls)).toEqual([{command:'terminal_tab_run',args:{sessionId:'display-work',multiplexer:{kind:'tmux',name:'work'},request:{name:'npm',directory:'/work/lazysh',command:'npm test'}}}]);

  await page.evaluate(()=>window.agentViewDesign.finishTab());
  await expect(agent.getByText('Started in tab npm.')).toBeVisible();
  await expect(command).toHaveCount(0);
  await expect(draft).toHaveValue('Keep this draft');
  await agent.getByRole('button',{name:'Show terminal'}).click();
  await expect(page.getByRole('region',{name:'Agent view',exact:true}).and(page.locator(':visible'))).toHaveCount(0);
  expect((await page.evaluate(()=>window.agentViewDesign.tabCalls)).map(call=>call.command)).toEqual(['terminal_tab_run','terminal_tab_focus']);
});

test('keeps the field and the Run button inside a window the keyboard has shrunk',async({page})=>{
  const agent=await openAgentView(page,{messages,state:'working'});
  await agent.getByRole('button',{name:'Run a command in a new terminal tab'}).click();
  await agent.getByRole('textbox',{name:'Command'}).fill('ls');
  await setKeyboard(page,true);
  const height=page.viewportSize()!.height;
  for(const control of [agent.getByRole('textbox',{name:'Command'}),agent.getByRole('button',{name:'Run in new tab'})]){
    const box=(await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y+box.height).toBeLessThanOrEqual(height);
  }
});
