import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentView} from './fixtures/agentViewHost';

/** Kimi Code's input box and `/undo` picker as its pane draws them, sized for the fixture terminal (the recorded screens are read by Vitest). */
const rule='─'.repeat(30),words=['alpha','bravo','charlie','delta','echo','foxtrot'];
const box=(text='')=>['',`╭${'─'.repeat(28)}╮`,`│ > ${text.padEnd(24)} │`,`╰${'─'.repeat(28)}╯`,' mock-model  /owned'];
const messages=words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:`Say ${word}`}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
const open=(page:Page,draft='')=>openAgentView(page,{agent:'kimi-code',state:'done',activity:'idle',messages,terminal:`\x1b[2J\x1b[H${box(draft).join('\r\n')}`});
/** A stand-in Kimi Code: `/undo` opens the picker on the newest prompt, arrows move it, Enter puts the prompt back in the box, Escape leaves.
 * The box then takes a clear, a paste and Enter. */
const standIn=(page:Page)=>page.evaluate(({words,rule,idle})=>{
  let selected=words.length-1,picking=false;
  const boxed=(text:string)=>idle.map(row=>row.startsWith('│ >')?`│ > ${text.padEnd(24)} │`:row);
  const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  // Five rows, the highlight third from the top away from either end, as Kimi Code scrolls them.
  const start=()=>Math.min(Math.max(selected-2,0),words.length-5);
  const picker=()=>[rule,' Select messages to undo',' ↑↓ navigate · Enter select','',...words.map((word,index)=>`   ${index===selected?'❯':' '} Say ${word}`).slice(start(),start()+5),'',rule,' mock-model  /owned'];
  window.agentViewDesign.onAction=action=>{
    const input=action.input as {kind?:string;rows?:number;enter?:boolean;text?:string}|undefined;
    if(input?.kind==='rewind'){selected=words.length-1;picking=true;draw(picker());}
    else if(input?.kind==='pick'&&picking){selected=Math.max(0,selected+input.rows!);picking=!input.enter;draw(input.enter?boxed(`Say ${words[selected]}`):picker());}
    // tmux before 3.5 cannot prove bracketed paste: an edit with a line break is refused before anything is cleared.
    else if((input as {paste?:true}|undefined)?.paste)throw {kind:'tmux_chat_stale'};
    else if(input?.kind==='insert')draw(boxed(input.text!));
    else if(input?.kind==='clear_input'||input?.kind==='pick')draw(idle);
    else if(input?.kind==='dismiss'){picking=false;draw(idle);}
  };
},{words,rule,idle:box()});
const askRewind=async(agent:Locator)=>{
  await agent.getByRole('button',{name:'Agent view options'}).click();
  await agent.getByRole('button',{name:'Rewind to an earlier message'}).click();
};
/** The stand-in agent, asked to rewind from the options, and the card its picker shows. */
const rewinding=async(page:Page)=>{
  const agent=await open(page);
  await standIn(page);
  await askRewind(agent);
  return {agent,picker:agent.getByRole('region',{name:'Dialog in the terminal'})};
};
const sent=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>{
  const input=(action as {input?:{kind:string;key?:string;rows?:number;enter?:boolean}}).input;
  return (action as {kind:string}).kind==='input'&&input?[input.kind==='pick'?`pick ${input.rows} ${input.enter}`:input.key??input.kind]:[];
}));

test('rewinds Kimi Code from the options, then edits the message in a composer and sends it',async({page})=>{
  const {agent,picker}=await rewinding(page);
  await expect(picker.getByRole('heading',{name:'Select messages to undo'})).toBeVisible();
  await expect(picker.getByRole('button',{name:'Request stop'})).toHaveCount(0);
  expect(await sent(page)).toEqual(['kimi_open']);
  await picker.getByRole('button',{name:'Say echo'}).click();
  await expect(picker).toContainText('goes back to Kimi Code\'s input box, where you can edit and send it');
  expect(await sent(page)).toEqual(['kimi_open']);
  await picker.getByRole('button',{name:'Yes, choose it'}).click();
  await expect(picker).toHaveCount(0);
  expect(await sent(page)).toEqual(['kimi_open','pick -1 false','pick 0 true']);
  const draft=agent.getByRole('textbox',{name:'Kimi Code\'s input box'});
  await expect(draft).toHaveValue('Say echo');
  const send=agent.getByRole('button',{name:'Send to terminal'});
  const [button,view]=[(await send.boundingBox())!,page.viewportSize()!];
  expect(button.x+button.width).toBeLessThanOrEqual(view.width);
  expect(Math.min(button.width,button.height)).toBeGreaterThanOrEqual(44);
  await draft.fill('Say golf');
  expect(await sent(page)).toEqual(['kimi_open','pick -1 false','pick 0 true']);
  await send.click();
  await expect(draft).toHaveCount(0);
  expect(await sent(page)).toEqual(['kimi_open','pick -1 false','pick 0 true','clear_input','insert','pick 0 true']);
  await expect(agent.getByRole('alert')).toHaveCount(0);
});

test('keeps a draft the host refused, and sends it once it is one line',async({page})=>{
  const {agent,picker}=await rewinding(page);
  await picker.getByRole('button',{name:'Say echo'}).click();
  await picker.getByRole('button',{name:'Yes, choose it'}).click();
  const draft=agent.getByRole('textbox',{name:'Kimi Code\'s input box'}),send=agent.getByRole('button',{name:'Send to terminal'});
  await draft.fill('Say golf\nand hotel');
  await send.click();
  await expect(agent.getByRole('alert')).toHaveText('Not sent. Check the input box in the terminal before sending again.');
  await expect(draft).toHaveValue('Say golf\nand hotel');
  await draft.fill('Say golf');
  await send.click();
  await expect(draft).toHaveCount(0);
  expect((await sent(page)).slice(-4)).toEqual(['clear_input','clear_input','insert','pick 0 true']);
});

test('Edit and resend from here highlights that prompt and leaves Enter to the person',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  const bubble=agent.locator('[data-message-id="u-alpha"]');
  await bubble.getByText('Say alpha').click();
  const edit=bubble.getByRole('button',{name:'Edit and resend from here'});
  const [button,view]=[(await edit.boundingBox())!,page.viewportSize()!];
  expect(button.x+button.width).toBeLessThanOrEqual(view.width);
  await edit.click();
  await expect.poll(()=>sent(page)).toEqual(['kimi_open',...Array(5).fill('pick -1 false')]);
  const picker=agent.getByRole('region',{name:'Dialog in the terminal'});
  await picker.getByRole('button',{name:'Cancel the dialog'}).click();
  await expect(picker).toHaveCount(0);
  expect(await sent(page)).toEqual(['kimi_open',...Array(5).fill('pick -1 false'),'dismiss']);
});

test('presses nothing while the Kimi Code input box holds a draft',async({page})=>{
  const agent=await open(page,'half a thought');
  await askRewind(agent);
  await expect(agent.getByRole('alert')).toHaveText('Clear the agent\'s input box first. Nothing was pressed.');
  await expect(agent.getByRole('textbox')).toHaveValue('half a thought');
  expect(await sent(page)).toEqual([]);
});

test('reaches a prompt older than the five listed without choosing one',async({page})=>{
  const {picker}=await rewinding(page);
  await expect(picker.getByRole('button',{name:'Say alpha'})).toHaveCount(0);
  await picker.getByRole('button',{name:'Older prompts'}).click();
  await expect(picker.getByRole('button',{name:'Say alpha'})).toBeVisible();
  expect(await sent(page)).toEqual(['kimi_open','pick -5 false']);
});

/** Kimi Code's approval panel as its pane draws it, with the highlight on row `at`. */
const approval=(at:number)=>[rule,'   ▶ Run this command?','','   $ rm -rf build','',
  ...['Approve once','Approve for this session','Reject','Reject with feedback'].map((label,index)=>`   ${index===at?'▶':' '} ${index+1}. ${label}`),
  '','   ↑/↓ select · 1/2/3/4 choose · ↵ confirm',rule];

test('answers a Kimi Code tool approval from the card, with a second tap for the session rule',async({page})=>{
  const agent=await open(page);
  await page.evaluate(({screens,idle})=>{
    const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
    let selected=0;
    window.agentViewDesign.onAction=action=>{
      const input=action.input as {kind?:string;rows?:number;enter?:boolean}|undefined;
      if(input?.kind==='pick'){selected+=input.rows!;draw(input.enter?idle:screens[selected]);}
    };
    draw(screens[0]);
  },{screens:[0,1,2,3].map(approval),idle:box()});
  const card=agent.getByRole('region',{name:'Dialog in the terminal'});
  await expect(card.getByRole('heading',{name:'Run this command?'})).toBeVisible();
  await expect(card.getByRole('button',{name:'Reject with feedback'})).toBeDisabled();
  await expect(card).toContainText('Reject with feedback is typed in the terminal.');
  await expect(card.getByRole('button',{name:/Cancel|Request stop/})).toHaveCount(0);
  await card.getByRole('button',{name:'Approve for this session'}).click();
  expect(await sent(page)).toEqual([]);
  await card.getByRole('button',{name:'Choose and keep it'}).click();
  await expect(card).toHaveCount(0);
  expect(await sent(page)).toEqual(['pick 1 false','pick 0 true']);
});
