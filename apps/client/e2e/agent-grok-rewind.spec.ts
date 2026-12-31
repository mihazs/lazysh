import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';
import {editOf,expectListFromMenu,expectNoRewindWhileWorking,rewindMessages} from './fixtures/rewindMessages';

const width=36;
/** Grok Build 1.0.116's box as its pane draws it, sized for the fixture terminal (the recorded screens are read by Vitest). */
const inner=width-8;
const box=(text='',keys='Shift+Tab:mode │ Ctrl+x:shortcuts')=>['',`  ╭${'─'.repeat(width-4)}╮`,`  │ ❯ ${text.padEnd(inner)} │`,`  ╰${'─'.repeat(width-11)} Mock ─╯`,'',`  ${keys}`];
const words=['alpha','bravo'];
const open=(page:Page,state:'done'|'working'='done')=>openAgentView(page,{agent:'grok-acp',state,messages:rewindMessages(words),terminal:`\x1b[2J\x1b[H${box().join('\r\n')}`});
/** A stand-in Grok Build: `/rewind` opens the list of turns, newest first and highlighted, Enter asks, and Yes puts the prompt back in the box. */
const standIn=(page:Page)=>page.evaluate(({words,idle,filled,inner})=>{
  const prompts=[...words].reverse().map(word=>`Say ${word}`);
  let shown:'idle'|'list'|'confirm'='idle',marked=0,held='';
  const draw=(rows:readonly string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  const panel=(rows:string[])=>draw(['',...['',...rows,''].map(row=>`  ┃  ${row}`),'','  Ctrl+x:shortcuts']);
  // The list marks its highlighted turn by background colour alone.
  const list=()=>panel(['Rewind to which turn?',...prompts.map((prompt,index)=>index===marked?`\x1b[48;2;54;54;54m· ${prompt}\x1b[0m`:`· ${prompt}`)]);
  const fill=(text:string)=>{held=text;draw(text?filled.map(row=>row.replace('@'.padEnd(inner),text.padEnd(inner))):idle);};
  window.agentViewDesign.onAction=action=>{
    const input=action.input as {kind?:string;text?:string;rows?:number;enter?:boolean}|undefined;
    if(input?.kind==='send'&&input.text==='/rewind'){shown='list';list();}
    else if(input?.kind==='clear_input')fill('');
    else if(input?.kind==='insert')fill(held+input.text);
    else if(input?.kind==='pick'){
      marked+=input.rows??0;
      if(!input.enter)list();
      else if(shown==='list'){shown='confirm';panel([`Rewind conversation to “${prompts[marked]}”?`,'y (●) Yes','a (○) Yes, and don\'t ask again','n (○) No']);}
      else {shown='idle';fill(prompts[marked]);}
    }
  };
},{words,idle:box(),filled:box('@','Enter:send │ Shift+Tab:mode'),inner});
const inputs=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>{
  const input=(action as {input?:{kind:string;text?:string;rows?:number;enter?:boolean}}).input;
  return input?.kind==='send'||input?.kind==='insert'?[input.text]:input?.kind==='pick'?[`${input.rows}${input.enter?' Enter':''}`]:input?[input.kind]:[];
}));
const draft=(agent:Locator)=>agent.getByRole('textbox',{name:'Draft for this terminal'});

test('edit from a message highlights it in Grok\'s list and the chosen prompt reaches the composer',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  await (await editOf(agent,'alpha')).click();
  await expect.poll(()=>inputs(page)).toEqual(['/rewind','1']);
  const list=agent.getByRole('region',{name:'Dialog in the terminal'});
  await list.getByRole('button',{name:/Say alpha/}).click();
  await list.getByRole('button',{name:'Yes',exact:true}).click();
  await expect(draft(agent)).toHaveValue('Say alpha');
  // Nothing is chosen or sent on its own: every key after the highlight came from a tap.
  expect(await inputs(page)).toEqual(['/rewind','1','0 Enter','0 Enter']);
  await expect(agent.getByRole('alert')).toHaveCount(0);
  // Edited here, it replaces Grok's copy, so the box never holds both.
  await draft(agent).fill('Say alpha again');
  await expect.poll(async()=>(await inputs(page)).slice(4)).toEqual(['clear_input','Say alpha again']);
});

test('the options menu opens Grok\'s list and presses nothing on it',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  await expectListFromMenu(page,agent);
  expect(await inputs(page)).toEqual(['/rewind']);
});

test('offers no rewind while Grok works',({page})=>expectNoRewindWhileWorking(open,page));
