import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

/** Claude Code's input box as the pane draws it: the box between two rules and the mode line under it. */
const rule='─'.repeat(30);
const claudeBox=(text:string)=>`\x1b[2J\x1b[H${['',rule,`❯ ${text}`,rule,'  ⏵⏵ auto mode on'].join('\r\n')}`;

test('continues in the composer a message started in the agent terminal, without moving Send',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('hello wor')});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveValue('hello wor');
  const note=agent.getByText('Mirrored from the terminal. Keep typing to continue it.');
  await expect(note).toBeVisible();
  // The line sits under the field row: the field and Send keep their row and alignment.
  const [row,send,line]=await Promise.all([agent.getByRole('form',{name:'Draft'}).boundingBox(),agent.getByRole('button',{name:'Send to the agent'}).boundingBox(),note.boundingBox()]);
  expect(send!.y).toBeGreaterThanOrEqual(row!.y);expect(send!.y+send!.height).toBeLessThanOrEqual(row!.y+row!.height+0.5);
  expect(line!.y).toBeGreaterThanOrEqual(row!.y+row!.height-0.5);
  // The caret is at the end of the mirrored text, so typing goes on from there.
  await field.pressSequentially('ld');
  await expect(field).toHaveValue('hello world');
  await expect(note).toHaveCount(0);
});

test('shows an empty composer for an empty agent input box, placeholder included',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('Try "create a util logging.py that..."')});
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('');
  await expect(agent.getByText(/Mirrored from the terminal|Not mirrored/)).toHaveCount(0);
});

test('pastes only what the composer added, then says why the terminal did not take it and offers Retry',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('hello wor')});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveValue('hello wor');
  await field.pressSequentially('ld');
  // The fixture's pane never redraws: the suffix does not show, so the whole box is cleared, and it does not empty either.
  const written=()=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>(action as {kind:string;input?:{kind:string}}).kind==='input'?[(action as {input:unknown}).input]:[]));
  await expect.poll(written,{timeout:10000}).toEqual([{kind:'insert',text:'ld'},{kind:'clear_input',lines:1}]);
  await expect(agent.getByText("Not mirrored: the terminal's message box could not be emptied.")).toBeVisible({timeout:10000});
  const retry=agent.getByRole('button',{name:'Retry'});
  await expect(retry).toBeVisible();
  // The note sits under the field row: Send keeps its row.
  const [row,send,line]=await Promise.all([agent.getByRole('form',{name:'Draft'}).boundingBox(),agent.getByRole('button',{name:'Send to the agent'}).boundingBox(),retry.boundingBox()]);
  expect(send!.y+send!.height).toBeLessThanOrEqual(row!.y+row!.height+0.5);expect(line!.y).toBeGreaterThanOrEqual(row!.y+row!.height-0.5);
});
