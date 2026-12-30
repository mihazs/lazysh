import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

const words=['alpha','bravo','charlie'];
const messages=words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:`Say ${word}`}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
/** OpenCode's input box as its pane draws it, sized for the fixture terminal (the recorded 100 and 46 column screens are read by Vitest). */
const box=(text='')=>['','  ┃',text?`  ┃  ${text}`:'  ┃','  ┃','  ┃  Build · Big Pickle OpenCode',`  ╹${'▀'.repeat(29)}`,'  /owned   ctrl+p commands'];
const open=async(page:Page)=>{
  const agent=await openAgentView(page,{agent:'opencode',state:'done',activity:'idle',messages,terminal:`\x1b[2J\x1b[H${box().join('\r\n')}`});
  // A stand-in OpenCode: `/timeline` lists the prompts newest first, Enter opens Message Actions, and Revert puts the prompt in the box.
  await page.evaluate(({words,box})=>{
    const panel='\x1b[48;2;20;20;20m',accent='\x1b[48;2;35;52;75m',end='\x1b[0m';
    const newest=[...words].reverse().map(word=>`Say ${word}`);
    const actions=['Jump to view message in session','Revert undo messages and files','Copy message text','Fork create a new session'];
    let list:'timeline'|'actions'|undefined,at=0,chosen='';
    const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
    const show=()=>{
      const title=list==='timeline'?'Search timeline':'Search actions';
      const rows=(list==='timeline'?newest.map(prompt=>`${prompt.padEnd(18)}12:34 PM`):actions).map((row,index)=>index===at?` ${panel}┃${accent}   ${row.padEnd(31)}${end}`:` ${panel}    ${row.padEnd(31)}${end}`);
      draw([` ${panel}    ${title.padEnd(27)}esc ${end}`,` ${panel}${' '.repeat(35)}${end}`,...rows,` ${panel}${' '.repeat(35)}${end}`,...box]);
    };
    window.agentViewDesign.onAction=action=>{
      const input=action.input as {kind?:string;text?:string;rows?:number;enter?:boolean}|undefined;
      if(input?.kind==='send'&&input.text==='/timeline'){list='timeline';at=0;show();}
      else if(input?.kind==='pick'&&list){
        at+=input.rows!;
        if(!input.enter)show();
        else if(list==='timeline'){chosen=newest[at];list='actions';at=0;show();}
        else if(at===1){list=undefined;draw(box.map((row,index)=>index===2?`  ┃  ${chosen}`:row));}
      }
    };
  },{words,box:box()});
  return agent;
};
const keys=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>{
  const input=(action as {input?:{kind:string;text?:string;rows?:number;enter?:boolean}}).input;
  return input?.kind==='send'?[input.text!]:input?.kind==='pick'?[`${input.rows}${input.enter?' Enter':''}`]:[];
}));
const card=(agent:Locator,title:string)=>agent.getByRole('region',{name:'Dialog in the terminal'}).filter({has:agent.page().getByRole('heading',{name:title})});
const revert=async(agent:Locator)=>{
  const actions=card(agent,'Message Actions');
  await expect(actions).toBeVisible();
  await actions.getByRole('button',{name:/^Revert/}).click();
  await expect(actions).toContainText('also restores the files changed');
  return actions;
};

test('edits an earlier OpenCode message: the app stops at Message Actions and the person confirms Revert',async({page})=>{
  const agent=await open(page);
  const bubble=agent.locator('[data-message-id="u-bravo"]');
  await bubble.getByText('Say bravo').click();
  await bubble.getByRole('button',{name:'Edit and resend from here'}).click();
  await expect.poll(()=>keys(page)).toEqual(['/timeline','1','0 Enter']);
  const actions=await revert(agent);
  // Nothing restores until the person says so.
  expect(await keys(page)).toEqual(['/timeline','1','0 Enter']);
  await actions.getByRole('button',{name:'Yes, choose it'}).click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('Say bravo');
  await expect(actions).toHaveCount(0);
});

test('rewinds from the Agent view options: the person picks the message in the timeline',async({page})=>{
  const agent=await open(page);
  await agent.getByRole('button',{name:'Agent view options'}).click();
  await agent.getByRole('button',{name:'Rewind to an earlier message'}).click();
  const timeline=card(agent,'Timeline');
  await expect(timeline.getByRole('button',{name:/Say alpha/})).toBeVisible();
  expect(await keys(page)).toEqual(['/timeline']);
  await timeline.getByRole('button',{name:/Say alpha/}).click();
  const actions=await revert(agent);
  await actions.getByRole('button',{name:'Yes, choose it'}).click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('Say alpha');
});
