import {describe,expect,it} from 'vitest';
import {ReportingAgent,TmuxReportingAgent,type Flavour} from './reportingAgent';
import type {ownedSshGui} from './sshUi';

// A real agent turn is a section of the conversation; the report of its pane is what binds the view to it.
const turns='section.agent-view:not([hidden]) section.agent-turn';

/** Opens the Agent view of the pane and waits until it follows the agent's own conversation. */
export async function showAgent(agent:ReportingAgent,expected:string) {
  const {browser}=agent;
  const tmux=agent instanceof TmuxReportingAgent?agent:undefined;
  let watching=await tmux?.watchBinding();
  try {
    await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Agent"]`)).click();
    const view=await browser.$('section.agent-view:not([hidden])');
    await view.waitForDisplayed({timeout:20_000});
    let lastText:string|undefined;
    try {await browser.waitUntil(async()=>{lastText=await view.getText();return lastText.includes(expected);},{timeout:30_000});}
    catch(error) {
      // The driver may already be gone: never let a diagnostic read replace the original wait failure.
      agent.gui.stage='owned Agent view follow';
      const rows=await agent.log().then(rows=>rows.length?rows:undefined).catch(()=>undefined);
      const observation={lastVisible:lastText?.slice(-512)??null,held:rows?.includes('HOLD')??null,
        expectedSubmitted:rows?.includes(`SUBMIT ${expected.replace(/^Answered: /,'')}`)??null,
        steps:rows?.filter(row=>/^(?:OPENCODE_(?:DATABASE|MESSAGE|REPORT)|(?:CLAUDE|GEMINI|GROK)_REPORT)_EXIT (?:(?:SessionStart|UserPromptSubmit|Stop|Notification) )?\d{1,3}$/.test(row)).slice(-8)??null};
      const binding=watching?await tmux?.finishBinding():undefined;
      watching=false;
      const report=await tmux?.reportBindingEvidence().catch(()=>({store:'unavailable'}));
      const reason=error instanceof Error?error.message:String(error);
      throw new Error(`The Agent view did not follow the reporting pane (${expected}); original wait: ${JSON.stringify(reason.slice(0,512))}; owned observation: ${JSON.stringify({...observation,report,binding})}`,{cause:error});
    }
    return view;
  } finally {
    if(watching)await tmux?.finishBinding();
  }
}
/** A reporting agent in a real tmux pane whose first prompt, typed in the terminal, seeds the conversation the Agent view then follows; all later input is from Agent view controls. */
export async function startSeeded(fixture:ReturnType<typeof ownedSshGui>) {
  const agent=await TmuxReportingAgent.start(fixture);
  await agent.type('first question');
  await agent.waitFor('SUBMIT first question');
  return {agent,view:await showAgent(agent,'Answered: first question')};
}

/** Sends `text` from the Agent view composer; the keys the pane receives are the typed prompt and one Enter. */
export async function sendFromView(agent:ReportingAgent,view:Awaited<ReturnType<typeof showAgent>>,text:string) {
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  await draft.setValue(text);
  await agent.browser.waitUntil(async()=>await draft.getValue()===text,{timeout:5_000,timeoutMsg:`WebDriver left ${JSON.stringify(await draft.getValue())} in the composer`});
  const send=await view.$('button[aria-label="Send to the agent"]');
  await send.waitForEnabled({timeout:20_000});await send.click();
}

/** A single question choice must reach the pane once, as only the digit, after the guarded Agent view reads the report. */
export async function answerLayoutQuestion(agent:ReportingAgent,view:Awaited<ReturnType<typeof showAgent>>) {
  await sendFromView(agent,view,'ask layout');
  await agent.waitFor('ASKING');
  const question=await view.$('section[aria-label="Question"]');
  await question.waitForDisplayed({timeout:30_000});
  const nested=await question.$('button[aria-label="Nested"]');
  await nested.waitForEnabled({timeout:20_000});
  const before=await agent.keys();
  await nested.click();
  await agent.waitFor('ANSWER 2');
  await agent.browser.waitUntil(async()=>(await view.getText()).includes('Chose Nested.'),{timeout:30_000});
  expect((await agent.log()).filter(row=>row.startsWith('ANSWER '))).toEqual(['ANSWER 2']);
  expect(await agent.keys()).toEqual([...before,'50']);
  await agent.expectSubmitted(['first question','ask layout']);
}

const showTerminal=async(agent:ReportingAgent)=>{
  await (await agent.browser.$(`${ReportingAgent.switcher} button[aria-label="Terminal"]`)).click();
  await agent.terminal.waitForDisplayed({timeout:20_000});
};

/** Waits until the Agent view header says the held turn is working. */
export async function waitWorking(agent:ReportingAgent,view:Awaited<ReturnType<typeof showAgent>>) {
  const header=await view.$('header');
  await agent.browser.waitUntil(async()=>String(await header.getProperty('textContent')).includes('Working'),{timeout:20_000,timeoutMsg:`The Agent view does not show the held turn as working: ${await header.getText()}`});
}

/** Stops the held turn with the Agent view's two-step Stop and waits until the view shows it interrupted: the first press only arms the button and sends nothing, the second delivers the agent's interrupt key profile. Returns how many keys the pane had received before. */
export async function stopFromView(agent:ReportingAgent,view:Awaited<ReturnType<typeof showAgent>>) {
  const {browser}=agent;
  const keysBefore=(await agent.keys()).length,interrupts=async()=>(await agent.log()).filter(row=>row==='INTERRUPT').length;
  const before=await interrupts();
  agent.gui.stage='owned Stop from the Agent view';
  const stop=await view.$('button[aria-label="Request stop"]');
  await browser.waitUntil(()=>stop.isEnabled(),{timeout:20_000,timeoutMsg:'The Agent view composer did not bind to the pane'});
  // The first press only arms the button: nothing reaches the pane before the confirmation.
  await stop.click();
  const confirm=await view.$('button[aria-label="Tap again to stop the agent"]');
  await confirm.waitForDisplayed({timeout:5_000});
  await confirm.waitForEnabled({timeout:5_000});
  expect((await agent.keys()).length).toBe(keysBefore);
  expect(await interrupts()).toBe(before);
  await confirm.click();
  try {
    await browser.waitUntil(async()=>(await interrupts())===before+1,{timeout:30_000,timeoutMsg:'The pane never received the interrupt'});
  } catch(error) {
    // Read evidence after the wait; computing the timeout message before polling reported zero keys even if Escape was delivered.
    throw new Error(`The pane never received the interrupt; key codes ${(await agent.keys()).slice(keysBefore).join(' ')}; native view: ${await view.getText()}`,{cause:error});
  }
  await browser.waitUntil(async()=>(await view.getText()).includes('Interrupted by the user.'),{timeout:30_000,timeoutMsg:'The interrupted turn did not reach the Agent view'});
  await browser.waitUntil(async()=>(await (await view.$$(turns)).at(-1)!.getAttribute('data-running'))===null,{timeout:20_000,timeoutMsg:'The Agent view still shows the stopped turn as running'});
  return keysBefore;
}

export async function openWithFirstPrompt(agent:ReportingAgent) {
  await agent.typePrompt('first question');
  await agent.browser.waitUntil(async()=>(await agent.submitted()).length===1,{timeout:20_000,timeoutMsg:'The first prompt did not reach the agent'});
  await agent.expectSubmitted(['first question']);
  return showAgent(agent,'Answered: first question');
}

/** The co-existence cases 1 to 3 of `docs/agent-view.md` over the real GUI, for a reporting agent that `start` runs in a pane of one multiplexer. `flavour` selects the agent's key profile and what its records show. */
export function reportingAgentCases(multiplexer:string,start:()=>Promise<ReportingAgent>,flavour:Flavour='claude') {
  const opencode=flavour==='opencode',recordsToolCalls=flavour==='gemini'||flavour==='grok';
  describe(multiplexer,()=>{
    it('keeps one connection, one PTY and its scrollback, and writes nothing to the pane, when Terminal, Agent and Terminal are switched mid-turn',async()=>{
      const agent=await start(),{browser,terminal}=agent;
      await agent.typePrompt('hold the build');
      await browser.waitUntil(async()=>(await agent.log()).includes('HOLD'),{timeout:20_000,timeoutMsg:'The held turn did not start'});
      await agent.expectSubmitted(['hold the build']);
      const before={pane:await agent.pane(),keys:await agent.keys(),node:terminal.elementId};
      expect(before.pane.count).toBe(1);

      agent.gui.stage='owned Agent view mid-turn';
      const view=await showAgent(agent,'hold the build');
      await terminal.waitForDisplayed({reverse:true});
      // The turn is still running: the multiplexer's state for the pane says working (a hook report, or Herdr's own read of the
      // screen) and the conversation has no answer yet.
      await waitWorking(agent,view);
      expect(await (await view.$(turns)).getAttribute('data-running')).toBe('true');

      agent.gui.stage='owned terminal after the mid-turn Agent view';
      await showTerminal(agent);
      expect((await browser.$('.terminal-canvas .xterm-screen')).elementId).toBe(before.node);
      expect({pane:await agent.pane(),keys:await agent.keys()}).toEqual({pane:before.pane,keys:before.keys});

      agent.gui.stage='owned Agent view again, then the turn ends';
      await showAgent(agent,'hold the build');
      await agent.release();
      await browser.waitUntil(async()=>(await view.getText()).includes('Finished the held work.'),{timeout:30_000,timeoutMsg:'The finished turn did not reach the Agent view'});
      expect(await browser.$$(turns)).toHaveLength(1);
      expect(await (await view.$(turns)).getAttribute('data-running')).toBeNull();
      await showTerminal(agent);
      expect((await agent.pane()).clients).toBe(before.pane.clients);
      expect(await agent.keys()).toEqual(before.keys);
    },180_000);

    /** The codes the pane receives for a prompt sent as text and Enter, as the agent's key log records them; a paste's start and end markers each log their Escape. */
    const keyCodes=(text:string)=>Array.from(text,character=>String(character.codePointAt(0)));
    // Gemini CLI reads a CR that follows typed text closely as a new line, so it gets a paste like OpenCode.
    const sentKeys=(text:string)=>opencode||flavour==='gemini'?['27',...keyCodes(text),'27']:keyCodes(text);

    it('shows a prompt sent from the Agent view once in the pane and as a turn of the conversation',async()=>{
      const agent=await start(),{browser,terminal}=agent;
      const view=await openWithFirstPrompt(agent);
      const keysBefore=(await agent.keys()).length;

      agent.gui.stage='owned prompt sent from the Agent view';
      const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
      await draft.setValue('Add a test');
      // The harness types through WebDriver: a character it drops here is not the pane's loss, so say which side lost it.
      await browser.waitUntil(async()=>await draft.getValue()==='Add a test',{timeout:5_000,timeoutMsg:`WebDriver left ${JSON.stringify(await draft.getValue())} in the composer, not the typed prompt`});
      const send=await view.$('button[aria-label="Send to the agent"]');
      await browser.waitUntil(()=>send.isEnabled(),{timeout:20_000,timeoutMsg:'The Agent view composer did not bind to the pane'});
      await send.click();
      try {await browser.waitUntil(async()=>(await view.getText()).includes('Answered: Add a test'),{timeout:30_000});}
      catch {
        // A prompt the pane never received fails here with the owned receiver's key-code diagnostic.
        await agent.expectSubmitted(['first question','Add a test']);
        // Tell a prompt that never reached the pane from one that arrived but never showed as a turn.
        throw new Error(`The sent prompt did not become a turn; pane submitted ${JSON.stringify(await agent.submitted())}, draft ${JSON.stringify(await draft.getValue())}, send enabled ${await send.isEnabled()}; agent log ${JSON.stringify(await agent.log())}, last key codes ${(await agent.keys()).slice(-40).join(' ')}`);
      }
      expect(await browser.$$(turns)).toHaveLength(2);
      // Each answer of these stand-ins records one tool call, shown as a card of its turn.
      // A turn's activity is collapsed: open each one before counting.
      if(recordsToolCalls) {
        for(const activity of await view.$$('.agent-turn-activity > summary'))await activity.click();
        await browser.waitUntil(async()=>await view.$$('.agent-tool').length===2,{timeout:10_000,timeoutMsg:`The turns do not show their tool cards: ${await view.getText()}`});
      }
      // The pane's process got the prompt and one Enter; a second delivery would log a second submission.
      await agent.expectSubmitted(['first question','Add a test']);
      // The guarded send ends the line with Enter, which the pane's tty delivers as CR or LF.
      const keys=(await agent.keys()).slice(keysBefore);
      expect(keys.slice(0,-1)).toEqual(sentKeys('Add a test'));expect(['13','10']).toContain(keys.at(-1));

      await showTerminal(agent);
      // The pane painted the prompt while hidden; it shows once, and the agent's own log above is the count of deliveries.
      await browser.waitUntil(async()=>(await terminal.getText()).includes('> Add a test'),{timeout:20_000,timeoutMsg:'The sent prompt is not shown in the pane'});
      expect((await terminal.getText()).split('> Add a test')).toHaveLength(2);
      expect((await agent.pane()).count).toBe(1);
    },180_000);

    // Only Claude Code's transcript format records its queue (`queue-operation`).
    it.skipIf(flavour!=='claude')('shows a prompt sent while the turn runs as one queued card and in the pane, and clears the card when the agent takes it',async()=>{
      const agent=await start(),{browser,terminal}=agent;
      await agent.typePrompt('hold the build and queue');
      await browser.waitUntil(async()=>(await agent.log()).includes('HOLD'),{timeout:20_000,timeoutMsg:'The held turn did not start'});
      const view=await showAgent(agent,'hold the build and queue');
      await waitWorking(agent,view);

      agent.gui.stage='owned prompt queued from the Agent view';
      await sendFromView(agent,view,'then run the tests');
      const card=await view.$('section[aria-label="Queued messages"]');
      try {await card.waitForDisplayed({timeout:30_000});}
      catch(error) {throw new Error(`The sent prompt did not show as a queued card; agent log ${JSON.stringify(await agent.log())}, view ${JSON.stringify(await view.getText())}`,{cause:error});}
      expect(await card.$$('article')).toHaveLength(1);
      expect(await card.getText()).toContain('then run the tests');
      // The agent queued it: nothing was submitted as a turn, and the turn still runs.
      expect((await agent.log()).filter(row=>row==='QUEUED then run the tests')).toHaveLength(1);
      await agent.expectSubmitted(['hold the build and queue']);
      expect(await (await view.$(turns)).getAttribute('data-running')).toBe('true');

      await showTerminal(agent);
      await browser.waitUntil(async()=>(await terminal.getText()).includes('queued: then run the tests'),{timeout:20_000,timeoutMsg:'The pane does not show the same queued input'});
      expect((await terminal.getText()).split('queued: then run the tests')).toHaveLength(2);
      await showAgent(agent,'then run the tests');

      agent.gui.stage='owned queued card clears when the agent takes the prompt';
      await agent.release();
      await browser.waitUntil(async()=>(await view.getText()).includes('Answered: then run the tests'),{timeout:30_000,timeoutMsg:`The queued prompt did not become a turn; agent log ${JSON.stringify(await agent.log())}`});
      await (await view.$('section[aria-label="Queued messages"]')).waitForExist({reverse:true,timeout:20_000,timeoutMsg:'The queued card is still shown after the agent took the prompt'});
      expect(await browser.$$(turns)).toHaveLength(2);
      await agent.expectSubmitted(['hold the build and queue','then run the tests']);
      await showTerminal(agent);
      await browser.waitUntil(async()=>(await terminal.getText()).includes('> then run the tests'),{timeout:20_000,timeoutMsg:'The pane does not show the taken prompt'});
      expect((await terminal.getText()).split('> then run the tests')).toHaveLength(2);
    },180_000);

    // Grok Build's Stop reads the pane's screen first, which this stand-in does not draw; a host test covers it (`local_attach_tests.rs`).
    it.skipIf(flavour==='grok')('stops the running turn with one confirmed Stop from the Agent view, shows the stopped agent in the pane, and does not resend it when the views switch',async()=>{
      const agent=await start(),{browser}=agent;
      await agent.typePrompt('hold the build');
      await browser.waitUntil(async()=>(await agent.log()).includes('HOLD'),{timeout:20_000,timeoutMsg:'The held turn did not start'});
      const view=await showAgent(agent,'hold the build');
      await waitWorking(agent,view);
      const keysBefore=await stopFromView(agent,view);

      // OpenCode takes two separate Escapes; other agents take one. Switching views must not resend either.
      await showTerminal(agent);
      await browser.waitUntil(async()=>(await agent.terminal.getText()).includes('Interrupted by the user.'),{timeout:20_000,timeoutMsg:'The pane does not show the stopped agent'});
      await showAgent(agent,'Interrupted by the user.');
      await showTerminal(agent);
      expect((await agent.keys()).slice(keysBefore)).toEqual(opencode?['27','27']:['27']);
      expect((await agent.log()).filter(row=>row==='INTERRUPT')).toHaveLength(1);
      await agent.expectSubmitted(['hold the build']);
    },180_000);

    it('shows a prompt typed in the terminal as a new turn of the Agent view within one follow interval',async()=>{
      const agent=await start(),{browser}=agent;
      const view=await openWithFirstPrompt(agent);

      // Both shows the pane and its conversation side by side, so the terminal takes the typing while the view follows.
      agent.gui.stage='owned prompt typed beside the Agent view';
      // The sessions list takes 300 px, and Both needs 1100 px of session area.
      await browser.setWindowSize(1500,900);
      await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Both"]`)).click();
      await agent.terminal.waitForDisplayed({timeout:20_000});await view.waitForDisplayed();
      await agent.typePrompt('Typed here');
      const sent=await agent.waitFor('SUBMIT Typed here');
      await browser.waitUntil(async()=>(await view.getText()).includes('Answered: Typed here'),{timeout:30_000,interval:50,timeoutMsg:'The typed prompt did not become a turn'});
      const latency=Date.now()-sent;
      console.info(`Owned Agent view follow latency=${latency}ms`);
      // One 2 second follow interval plus the SSH exec round trip and the shared runner's slack.
      expect(latency).toBeLessThan(5000);
      expect(await browser.$$(turns)).toHaveLength(2);
      await agent.expectSubmitted(['first question','Typed here']);
    },180_000);
  });
}
