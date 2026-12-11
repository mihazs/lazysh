import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

test('pastes and restores a native draft beyond the old character ceiling without sending',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  const text='large 😀 世界\n'.repeat(8000)+'tail';
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.evaluate(value=>navigator.clipboard.writeText(value),text);
  await field.press('Control+V');
  await expect.poll(async()=> (await field.inputValue()).length).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
  await expect(agent.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
  await expect(agent.getByText('Too long for confirmed input (65,536 bytes). Your draft is kept here.')).toBeVisible();
  await expect.poll(()=>page.evaluate(value=>{
    const stored=JSON.parse(localStorage.getItem('lazysh.agentDrafts.v1')??'{}') as Record<string,{text:string}>;
    return Object.values(stored).some(row=>row.text===value);
  },text)).toBe(true);
  // Wait past the input mirror debounce: the oversize draft is never partly written to the editor.
  await page.waitForTimeout(700);
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
  await page.reload();
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await page.getByRole('group',{name:'Session view',exact:true}).getByRole('button',{name:'Agent',exact:true}).click();
  await expect.poll(async()=> (await field.inputValue()).length).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
});
