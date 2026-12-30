import {describe,expect,it} from 'vitest';
import {setTimeout as delay} from 'node:timers/promises';
import {showAgent} from './agentViewScenarios';
import {composePinyin} from './composePinyin';
import {NativeGui} from './fixture';
import {IME_TEXT} from './inputMethod';
import {ReportingAgent,TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui,typeText} from './sshUi';

const fixture=ownedSshGui();

/** An agent whose input box holds the composer draft, after one prompt typed in the terminal: its pane, the Agent view and the draft. */
async function mirrored(launch?:()=>Promise<NativeGui>,asClaude=false) {
  const agent=await TmuxReportingAgent.start(fixture,'claude',launch,asClaude),{browser}=agent;
  const open=(view:'Agent'|'Terminal'|'Both')=>browser.$(`${ReportingAgent.switcher} button[aria-label="${view}"]`).click();
  const box=(text:string)=>browser.waitUntil(async()=>(await agent.ssh.tmux(['capture-pane','-p','-t',agent.name])).split('\n').some(row=>row.trimEnd()===`❯ ${text}`.trimEnd()),
    {timeout:20_000,timeoutMsg:`The input box of the pane does not hold ${JSON.stringify(text)}`});
  await agent.type('box');
  await agent.waitFor('SUBMIT box');
  const view=await showAgent(agent,'Answered: box');
  await (await view.$('section.agent-composer[data-ready]')).waitForExist({timeout:20_000});
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  const holds=(text:string)=>browser.waitUntil(async()=>await draft.getValue()===text,{timeout:20_000,timeoutMsg:`The composer does not hold ${JSON.stringify(text)}`});
  return {agent,view,draft,open,box,holds};
}

describe('the Agent composer and the input box of an agent in a real tmux pane',()=>{
  it('stay in step across switches between the Agent and Terminal views, submitting nothing',async()=>{
    const {agent,draft,open,box,holds}=await mirrored(),{browser,terminal}=agent;

    agent.gui.stage='owned switch to the terminal right after typing in the composer';
    await draft.setValue('left at once');
    await open('Terminal');
    await box('left at once');

    agent.gui.stage='owned terminal typing taken back into the composer';
    await terminal.click();
    await typeText(browser,' and more');
    await box('left at once and more');
    await open('Agent');
    await holds('left at once and more');
    expect(await agent.submitted()).toEqual(['box']);
  },180_000);

  it('stay in step in the Both layout, and a prompt entered in the terminal reaches the agent once and updates both',async()=>{
    const {agent,view,draft,open,box,holds}=await mirrored(),{browser,terminal}=agent;

    agent.gui.stage='owned Both layout';
    await browser.setWindowSize(1500,900);
    await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Both"]`)).waitForExist({timeout:10_000});
    const width=()=>agent.ssh.tmux(['display-message','-p','-t',agent.name,'#{pane_width}']);
    const alone=await width();
    await open('Both');
    // The terminal shares the width now: type only once its pane has the new size, not while it redraws.
    await browser.waitUntil(async()=>await width()!==alone,{timeout:20_000,timeoutMsg:'The pane did not take the Both layout width'});
    await box('');
    await draft.setValue('beside the pane');
    await box('beside the pane');
    await terminal.click();
    await typeText(browser,' and typed');
    await holds('beside the pane and typed');
    expect(await terminal.isDisplayed()).toBe(true);
    expect(await view.isDisplayed()).toBe(true);
    await agent.expectSubmitted(['box']);

    agent.gui.stage='owned prompt entered beside the Agent view';
    await typeText(browser,'\n');
    await browser.waitUntil(async()=>(await view.getText()).includes('Answered: beside the pane and typed'),{timeout:30_000,timeoutMsg:'The Agent view did not show the answer'});
    await holds('');
    await box('');
    await agent.expectSubmitted(['box','beside the pane and typed']);
  },180_000);

  it('writes what a real input method composed in the composer into the box once, without submitting it',async()=>{
    const {agent,draft,box,holds}=await mirrored(()=>NativeGui.startWithInputMethod()),{gui,browser}=agent;
    await composePinyin(gui,browser,()=>draft.click());
    await holds(IME_TEXT);
    await box(IME_TEXT);
    // A duplicate or a late write would arrive after the first one.
    await delay(2000);
    await box(IME_TEXT);
    expect(await draft.getValue()).toBe(IME_TEXT);
    await agent.expectSubmitted(['box']);
  },180_000);

  it('submits a draft mirrored from the composer, and one edited in the terminal, exactly once on Send',async()=>{
    const {agent,view,draft,open,box,holds}=await mirrored(undefined,true),{browser,terminal}=agent;
    const submitted=['box'];
    // The pane already holds `text`: Send may only move to its end and press Enter once, never type it again.
    const send=async(text:string)=>{
      const before=(await agent.keys()).length,button=await view.$('button[aria-label="Send to the agent"]');
      await button.waitForEnabled({timeout:20_000});await button.click();
      submitted.push(text);
      await agent.waitFor(`SUBMIT ${text}`);
      await holds('');
      // Ctrl+E, then one Enter, which a bash read reports as CR or LF.
      expect((await agent.keys()).slice(before)).toEqual(['5',expect.stringMatching(/^1[03]$/)]);
      await agent.expectSubmitted(submitted);
    };

    agent.gui.stage='owned Send of a draft mirrored from the composer';
    await draft.setValue('mirrored once');
    await box('mirrored once');
    await send('mirrored once');

    agent.gui.stage='owned Send of a mirrored draft edited in the terminal';
    await draft.setValue('edited in');
    await box('edited in');
    await open('Terminal');
    await terminal.click();
    await typeText(browser,' the terminal');
    await box('edited in the terminal');
    await open('Agent');
    await holds('edited in the terminal');
    await send('edited in the terminal');
  },180_000);
});
