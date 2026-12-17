import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {setKeyboard} from './fixtures/softKeyboard';

const messages=[{id:'p1',role:'user',blocks:[{type:'text',text:'Explain the build'}]},{id:'a1',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}]}];

test('runs one command and reads the verified output in Agent view while preserving the draft and layout',async({page})=>{
  const quickOutput={receipt:'owned-command-4',text:'<result>npm test passed</result>',truncated:true};
  const history=Array.from({length:24},(_,index)=>messages.map(message=>({...message,id:`${message.id}-${index}`}))).flat();
  const agent=await openAgentView(page,{messages:history,state:'working',quickOutput});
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
  const transcript=agent.getByRole('region',{name:'Conversation messages'});
  const position=await transcript.evaluate(list=>{
    list.scrollTop=Math.floor((list.scrollHeight-list.clientHeight)/2);
    return list.scrollTop;
  });
  expect(position).toBeGreaterThan(0);
  await draft.evaluate((field:HTMLTextAreaElement)=>field.setSelectionRange(2,7));
  await agent.getByRole('button',{name:'View output'}).click();
  const output=agent.getByRole('region',{name:'Command output'});
  await expect(output.locator('pre')).toHaveText(quickOutput.text);
  await expect(output.getByText('Only recent output is shown.')).toBeVisible();
  const refresh=agent.getByRole('button',{name:'Refresh',exact:true});
  await expect(refresh).toBeFocused();
  await refresh.click();
  await expect(output.locator('pre')).toHaveText(quickOutput.text);
  await expect(agent).toBeVisible();
  await expect(agent.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  await expect(draft).toHaveValue('Keep this draft');
  expect(await draft.evaluate((field:HTMLTextAreaElement)=>[field.selectionStart,field.selectionEnd])).toEqual([2,7]);
  expect(await transcript.evaluate(list=>list.scrollTop)).toBe(position);
  expect((await agent.locator('header').boundingBox())!.y).toBe(header.y);
  const calls=await page.evaluate(()=>window.agentViewDesign.tabCalls);
  expect(calls.slice(1)).toEqual(Array.from({length:2},()=>({command:'terminal_tab_output',args:{sessionId:'display-work',receipt:quickOutput.receipt}})));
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
