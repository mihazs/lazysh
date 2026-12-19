import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

test.describe.configure({timeout:60000});
const fresh={pid:4242};
const inputKinds=()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').map(action=>action.input!.kind);

for(const agent of ['claude','codex'] as const)test(`sends the first ${agent} prompt once from a pane that has reported nothing`,async({page})=>{
  const view=await openAgentView(page,{agent,fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await expect(view.getByText('No agent conversation for this terminal.')).toHaveCount(0);
  await field.fill('first prompt\nin two lines');
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual(['first prompt\nin two lines']);
  expect(await page.evaluate(inputKinds)).toEqual(['stage_prompt','commit_prompt']);
  // Every step named the one process of the pane, never a transcript.
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').every(action=>JSON.stringify((action as unknown as {source:unknown}).source)===JSON.stringify({agent:(action as unknown as {source:{agent:string}}).source.agent,path:'',view:'fresh',inlineImages:false,panePid:4242})))).toBe(true);
  await field.fill('a second prompt');
  await expect(send).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
});

test('keeps the same native field, focus, caret and draft when the process reports its conversation',async({page})=>{
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('owned unsent draft');
  await field.evaluate((element:HTMLTextAreaElement)=>{element.dataset.same='1';element.focus();element.setSelectionRange(5,5);});
  await page.evaluate(()=>window.agentViewDesign.reportFresh());
  await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.some(action=>action.kind==='bind'&&JSON.stringify(action).includes('"view":"conversation"'))),{timeout:15000}).toBe(true);
  await expect(field).toHaveValue('owned unsent draft');
  await expect(field).toBeFocused();
  expect(await field.evaluate((element:HTMLTextAreaElement)=>[element.dataset.same,element.selectionStart,element.selectionEnd])).toEqual(['1',5,5]);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('gives a replaced process of the same pane an empty editor, not the draft of the first one',async({page})=>{
  const view=await openAgentView(page,{agent:'codex',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('written for the first process');
  await page.evaluate(()=>window.agentViewDesign.replaceFreshProcess(4243));
  await expect(field).toHaveValue('',{timeout:15000});
  await expect(view.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});
