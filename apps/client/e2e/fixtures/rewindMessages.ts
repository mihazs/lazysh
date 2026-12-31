import {expect,type Locator,type Page} from '@playwright/test';

/** A conversation of one "Say <word>" prompt and its answer per word, as the rewind specs use it. */
export const rewindMessages=(words:readonly string[])=>words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:`Say ${word}`}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
/** A tap or the pointer over a message shows what it offers. */
export const editOf=async(agent:Locator,word:string)=>{
  const bubble=agent.locator(`[data-message-id="u-${word}"]`);
  await bubble.getByText(`Say ${word}`).click();
  return bubble.getByRole('button',{name:'Edit and resend from here'});
};
export async function expectNoRewindWhileWorking(open:(page:Page,state:'working')=>Promise<Locator>,page:Page){
  const agent=await open(page,'working');
  await agent.locator('[data-message-id="u-alpha"]').getByText('Say alpha').click();
  await expect(agent.getByRole('button',{name:'Edit and resend from here'})).toHaveCount(0);
}
/** Rewind from the options shows the agent's own list, inside the screen. */
export async function expectListFromMenu(page:Page,agent:Locator){
  await agent.getByRole('button',{name:'Agent view options'}).click();
  await agent.getByRole('button',{name:'Rewind to an earlier message'}).click();
  const list=agent.getByRole('region',{name:'Dialog in the terminal'});
  await expect(list.getByRole('button',{name:/Say bravo/})).toBeVisible();
  const [bounds,view]=[(await list.boundingBox())!,page.viewportSize()!];
  expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(view.width);
}
