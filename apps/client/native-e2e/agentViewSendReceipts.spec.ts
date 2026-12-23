import {expect,it} from 'vitest';
import {sendFromView,startSeeded} from './agentViewScenarios';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const draftField='textarea[aria-label="Draft for this terminal"]';

it('shows Not sent for a send the pane refused, and Retry delivers it once',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;
  const keysBefore=await agent.keys();
  // A pane in copy mode takes no input: the guarded send is refused before anything is written.
  await agent.ssh.tmux(['copy-mode','-t',agent.name]);
  agent.gui.stage='owned send refused by a pane in copy mode';
  await sendFromView(agent,view,'not while copying');
  const notice=await view.$('.agent-composer-notice');
  await notice.waitForDisplayed({timeout:30_000,timeoutMsg:'The refused send showed no notice'});
  expect(await notice.getText()).toContain('Message not sent');
  expect(await agent.keys()).toEqual(keysBefore);
  await agent.expectSubmitted(['first question']);
  expect(await (await view.$(draftField)).getValue()).toBe('not while copying');

  agent.gui.stage='owned Retry after the pane left copy mode';
  await agent.ssh.tmux(['send-keys','-t',agent.name,'-X','cancel']);
  await (await notice.$('button=Retry')).click();
  await browser.waitUntil(async()=>(await view.getText()).includes('Answered: not while copying'),{timeout:30_000,timeoutMsg:'Retry did not deliver the prompt'});
  await agent.expectSubmitted(['first question','not while copying']);
},180_000);

it('offers no Retry for a delivery the pane took but tmux never acknowledged',async()=>{
  const {agent,view}=await startSeeded(fixture),{browser}=agent;
  const draft=await view.$(draftField),send=await view.$('button[aria-label="Send to the agent"]');
  await draft.setValue('lost acknowledgement');
  await send.waitForEnabled({timeout:20_000});
  // The hook holds only the client that sent the keys, past the host's deadline: the pane has them, the app never hears so.
  await agent.ssh.tmux(['set-hook','-g','after-send-keys','run-shell "sleep 8"']);
  agent.gui.stage='owned send with a lost acknowledgement';
  await send.click();
  await agent.waitFor('SUBMIT lost acknowledgement');
  const notice=await view.$('.agent-composer-notice');
  await notice.waitForDisplayed({timeout:30_000,timeoutMsg:'The unacknowledged send showed no notice'});
  expect(await notice.getText()).toContain('Delivery not confirmed');
  expect(await (await notice.$('button=Retry')).isExisting()).toBe(false);
  expect(await (await view.$('button=Retry')).isExisting()).toBe(false);
  expect(await draft.getValue()).toBe('lost acknowledgement');
  expect(await send.isEnabled()).toBe(false);
  // The conversation shows the prompt arrived, once, and nothing resends it after the hook lets go.
  await browser.waitUntil(async()=>(await view.getText()).includes('Answered: lost acknowledgement'),{timeout:30_000,timeoutMsg:'The delivered prompt did not reach the conversation'});
  await browser.pause(8_000);
  await agent.expectSubmitted(['first question','lost acknowledgement']);
},180_000);
