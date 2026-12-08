import {expect,test} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

/** Claude Code's input box with the suggested next prompt it draws in faint text (SGR 2), as recorded from 2.1.326. */
const rule='─'.repeat(30);
const claudeBox=(suggestion:string)=>`\x1b[2J\x1b[H${['',rule,`\x1b[39m❯ \x1b[2m${suggestion}\x1b[0m`,rule,'  ⏵⏵ auto mode on'].join('\r\n')}`;

test('shows the agent\'s suggested next prompt as the placeholder and takes it with Tab or the chip, never as typed text',async({page,isMobile})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('commit this')});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveAttribute('placeholder','commit this');
  // Faint text in the agent's box is not a draft: nothing is mirrored and nothing is counted as typed.
  await expect(field).toHaveValue('');
  await expect(agent.getByText(/Mirrored from the terminal|Not mirrored/)).toHaveCount(0);
  const chip=agent.getByRole('button',{name:'Use suggestion: commit this'});
  await expect(chip).toBeVisible();
  // The chip is a finger-sized pill on a phone and does not move Send out of the composer row.
  if(isMobile) expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(34);
  if(isMobile) await chip.tap(); else {await field.focus();await page.keyboard.press('Tab');}
  await expect(field).toHaveValue('commit this');
  await expect(chip).toHaveCount(0);
  await expect(field).toHaveAttribute('placeholder','Message to the agent');
  await expect(agent.getByRole('button',{name:'Send to the agent'})).toBeEnabled();
});
