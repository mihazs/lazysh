import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {onAdapter} from './fixtures/terminalState';
import {openLocal,tabs} from './fixtures/localCompanion';

test('a local tmux Agent view sends once and switches back to the same terminal history',async({page})=>{
  const earlier=Array.from({length:100},(_,index)=>`Owned local history ${index}`).join('\r\n');
  const agent=await openAgentView(page,{local:true,agent:'codex',state:'done',activity:'idle',terminal:earlier+'\r\n',
    messages:[{id:'p',role:'user',blocks:[{type:'text',text:'first local question'}]},
      {id:'a',role:'assistant',blocks:[{type:'text',text:'first local answer'}]}]});
  const command='second local question';
  await page.evaluate(()=>{
    const host=window.agentViewDesign;
    host.onAction=action=>{
      const input=action.input as {kind?:string;text?:string}|undefined;
      if(action.kind==='input'&&input?.kind==='send')host.screen(input.text+'\r\n');
    };
  });
  const views=page.getByRole('group',{name:'Session view',exact:true});
  const terminal=views.getByRole('button',{name:'Terminal',exact:true});
  const chat=views.getByRole('button',{name:'Agent',exact:true});
  await terminal.click();
  const history=()=>onAdapter(page,adapter=>adapter.readRows!(0,160).join('\n'));
  await expect.poll(history).toContain('Owned local history 0');
  await expect.poll(history).toContain('Owned local history 99');
  await chat.click();
  await expect(agent.getByText('first local answer',{exact:true})).toBeVisible();
  const draft=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await draft.fill(command);
  await terminal.click();await chat.click();
  await expect(draft).toHaveValue(command);
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input')))
    .toEqual([expect.objectContaining({input:{kind:'send',text:command}})]);
  await terminal.click();
  await expect.poll(history).toContain(command);
  const after=await history();
  expect(after).toContain('Owned local history 0');
  expect(after).toContain('Owned local history 99');
  expect(after.split(command)).toHaveLength(2);
  expect(await page.evaluate(()=>window.agentViewDesign.connectionCalls)).toEqual(['local_connect']);
});

for(const location of ['folder','new','worktree'] as const)test(`a local launcher reviews and starts the ${location} target in its own Agent view`,async({page})=>{
  await openLocal(page,true);
  await page.getByRole('group',{name:'Session view',exact:true}).getByRole('button',{name:'Agent',exact:true}).click();
  await page.getByRole('button',{name:'Agent view options',exact:true}).click();
  await page.getByRole('group',{name:'Agent view options'}).getByRole('button',{name:'New agent',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'New agent'});
  await dialog.getByRole('combobox',{name:'Agent'}).selectOption('codex');
  let target:Record<string,unknown>;
  if(location==='worktree'){
    await dialog.getByRole('radio',{name:'A new Git worktree'}).check();
    await dialog.getByRole('textbox',{name:'A folder inside the Git repository'}).fill('/work/app/src');
    await dialog.getByRole('button',{name:'Read the repository'}).click();
    await dialog.getByRole('textbox',{name:'New branch'}).fill('feat/local');
    await expect(dialog.getByRole('textbox',{name:'Worktree path'})).toHaveValue('/work/app-worktrees/feat-local');
    target={type:'worktree',repository:'/work/app',branch:'feat/local',base:'main',path:'/work/app-worktrees/feat-local'};
  }else{
    if(location==='new')await dialog.getByRole('radio',{name:'A new folder'}).check();
    await dialog.getByRole('textbox',{name:'Host folder'}).fill('/work/app');
    target={type:'directory',label:'app',directory:'/work/app',...(location==='new'?{create:true}:{})};
  }
  await dialog.getByRole('button',{name:'Review commands'}).click();
  await expect(dialog.locator('ol code')).toHaveText("'codex'");
  const launches=()=>page.evaluate(()=>window.localLaunchCalls);
  const reviewed=await launches();
  expect(reviewed).toEqual([{command:'terminal_launch_plan',request:{target,agent:{kind:'codex',name:expect.stringMatching(/^codex-[a-f0-9]{8}$/)},terminalId:expect.stringMatching(/^[a-f0-9]{32}$/)}}]);
  await dialog.getByRole('button',{name:'Create and start agent'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Agent view'}).and(page.locator(':visible')).getByText('hello from the selected local launch',{exact:true})).toBeVisible();
  expect(await launches()).toEqual([...reviewed,...['terminal_launch_prepare','local_agent_terminal'].map(command=>({command,sessionId:tabs[0],request:reviewed[0].request}))]);
  expect(await page.evaluate(()=>window.localConnects)).toBe(1);
});
