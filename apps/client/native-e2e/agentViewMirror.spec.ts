import {describe,expect,it} from 'vitest';
import {showAgent} from './agentViewScenarios';
import {ReportingAgent,TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui,typeText} from './sshUi';

const fixture=ownedSshGui();

describe('the Agent composer and the input box of an agent in a real tmux pane',()=>{
  it('stay in step across switches between the Agent and Terminal views, submitting nothing',async()=>{
    const agent=await TmuxReportingAgent.start(fixture),{browser,terminal}=agent;
    const open=(view:'Agent'|'Terminal')=>browser.$(`${ReportingAgent.switcher} button[aria-label="${view}"]`).click();
    const box=(text:string)=>browser.waitUntil(async()=>(await agent.ssh.tmux(['capture-pane','-p','-t',agent.name])).split('\n').some(row=>row.trimEnd()===`❯ ${text}`),
      {timeout:20_000,timeoutMsg:`The input box of the pane does not hold ${JSON.stringify(text)}`});
    await agent.type('box');
    await agent.waitFor('SUBMIT box');
    const view=await showAgent(agent,'Answered: box');
    await (await view.$('section.agent-composer[data-ready]')).waitForExist({timeout:20_000});
    const draft=await view.$('textarea[aria-label="Draft for this terminal"]');

    agent.gui.stage='owned switch to the terminal right after typing in the composer';
    await draft.setValue('left at once');
    await open('Terminal');
    await box('left at once');

    agent.gui.stage='owned terminal typing taken back into the composer';
    await terminal.click();
    await typeText(browser,' and more');
    await box('left at once and more');
    await open('Agent');
    await browser.waitUntil(async()=>await draft.getValue()==='left at once and more',{timeout:20_000,timeoutMsg:'The composer did not take what was typed in the terminal'});
    expect(await agent.submitted()).toEqual(['box']);
  },180_000);
});
