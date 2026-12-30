import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {editOf,expectNoRewindWhileWorking,rewindMessages} from './fixtures/rewindMessages';

const width=36;
const footer=' workspace (/directory)    sandbox';
/** Gemini CLI 0.72.0's box as its pane draws it, sized for the fixture terminal (the recorded screens are read by Vitest). */
const box=(text='  Type your message or @path/to/file',below:string[]=[])=>['','▄'.repeat(width),` > ${text}`,'▀'.repeat(width),...below,footer];
const words=['alpha','bravo'];
const messages=rewindMessages(words);
const open=(page:Page,state:'done'|'working'='done')=>openAgentView(page,{agent:'gemini',state,activity:'idle',messages,terminal:`\x1b[2J\x1b[H${box().join('\r\n')}`});
/** A stand-in Gemini CLI: pasted `/rewind` shows its command list, Enter the prompt list, the arrows move the highlight and the restore choice puts the prompt back in the box. */
const standIn=(page:Page)=>page.evaluate(({words,idle,command,width})=>{
  const prompts=[...words.map(word=>`Say ${word}`),'Stay at current position'];
  let shown:'idle'|'list'|'confirm'='idle',marked=prompts.length-1,chosen=0;
  const draw=(rows:readonly string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  const framed=(rows:string[])=>['╭'+'─'.repeat(width-2)+'╮',...rows.map(row=>`│ ${row.padEnd(width-4)} │`),'╰'+'─'.repeat(width-2)+'╯'];
  const list=()=>draw(framed(['> Rewind','',...prompts.flatMap((prompt,index)=>[`${index===marked?'● ':'  '}${prompt}`,index===words.length?'  Cancel rewind and stay here':'  No files have been changed','']),'(Use Enter to select a message,','Esc to close, Right/Left to','expand/collapse)']));
  const confirm=()=>draw(framed(['Confirm Rewind','','No code changes to revert.','','Select an action:','',`${marked?'  ':'● '}1. Rewind conversation`,`${marked?'● ':'  '}2. Do nothing (esc)`]));
  window.agentViewDesign.onAction=action=>{
    const input=action.input as {kind?:string;text?:string;rows?:number;enter?:boolean}|undefined;
    if(input?.kind==='insert')draw(command);
    else if(input?.kind==='pick'){
      marked+=input.rows??0;
      if(!input.enter){if(shown==='list')list();else confirm();}
      else if(shown==='idle'){shown='list';list();}
      else if(shown==='list'){shown='confirm';chosen=marked;marked=0;confirm();}
      else {shown='idle';draw(idle.map(row=>row.replace('  Type your message or @path/to/file',prompts[chosen])));}
    }
  };
},{words,idle:box(),command:box('/rewind',[' rewind   Jump back to a specific m…']),width});
const inputs=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>{
  const input=(action as {input?:{kind:string;text?:string;rows?:number;enter?:boolean}}).input;
  return input?.kind==='insert'?[input.text]:input?.kind==='pick'?[`${input.rows}${input.enter?' Enter':''}`]:input?.kind==='send'?['send']:[];
}));
const draft=(agent:Locator)=>agent.getByRole('textbox',{name:'Draft for this terminal'});

test('edit from a message highlights it in Gemini\'s list and the chosen prompt reaches the composer',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  await (await editOf(agent,'alpha')).click();
  await expect.poll(()=>inputs(page)).toEqual(['/rewind','0 Enter','-2']);
  const list=agent.getByRole('region',{name:'Dialog in the terminal'});
  await list.getByRole('button',{name:/Say alpha/}).click();
  await list.getByRole('button',{name:/Rewind conversation/}).click();
  await expect(draft(agent)).toHaveValue('Say alpha');
  // Nothing is restored or sent on its own: every key after the highlight came from a tap.
  expect(await inputs(page)).toEqual(['/rewind','0 Enter','-2','0 Enter','0 Enter']);
});

test('the options menu opens Gemini\'s list and presses nothing on it',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  await agent.getByRole('button',{name:'Agent view options'}).click();
  await agent.getByRole('button',{name:'Rewind to an earlier message'}).click();
  const list=agent.getByRole('region',{name:'Dialog in the terminal'});
  await expect(list.getByRole('button',{name:/Say bravo/})).toBeVisible();
  const [bounds,view]=[(await list.boundingBox())!,page.viewportSize()!];
  expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(view.width);
  expect(await inputs(page)).toEqual(['/rewind','0 Enter']);
  await expect(agent.getByRole('alert')).toHaveCount(0);
});

test('offers no rewind while Gemini works',({page})=>expectNoRewindWhileWorking(open,page));
