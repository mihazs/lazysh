import {expect,it} from 'vitest';
import {setTimeout as delay} from 'node:timers/promises';
import {NativeGui} from './fixture';
import {IME_TEXT} from './inputMethod';
import {composePinyin} from './composePinyin';
import {SshFixture} from '../../../tests/support/sshFixture';
import {herdrTools} from '../../../tests/support/androidHerdr';
import {openOwnedSsh,challengeOwnedSsh,disconnectOwnedSsh,ownedSshGui,startOwnedReceiver,workspaceAction} from './sshUi';

const fixture=ownedSshGui();
it('commits Pinyin composed through a real IBus in the WebKitGTK terminal and its owned SSH receiver gets the bytes once',async()=>{
  fixture.captureSafe=false;
  const tools=herdrTools(),ssh=fixture.ssh=await SshFixture.start(tools);
  const gui=fixture.gui=await NativeGui.startWithInputMethod();
  const {browser,terminal,owner}=await openOwnedSsh(gui,ssh);
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  const {bytes}=await startOwnedReceiver(gui,ssh,terminal,tools.receiverBinary,'IME');
  fixture.captureSafe=true;
  await composePinyin(gui,browser,()=>terminal.click());
  const committed=Buffer.from(IME_TEXT);
  await browser.waitUntil(async()=>(await bytes()).equals(committed),{timeout:10_000,timeoutMsg:'Committed Pinyin did not reach the owned SSH receiver'});
  // A duplicate or a late edit would arrive after the first copy.
  await delay(2000);
  expect(await bytes()).toEqual(committed);
  expect(await gui.appOwner()).toEqual(owner);expect(gui.connections).toBe(0);
  await disconnectOwnedSsh(gui,terminal);
},180_000);

it('commits Pinyin composed through a real IBus into the Chat composer draft',async()=>{
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const gui=fixture.gui=await NativeGui.startWithInputMethod();
  const {browser,terminal,owner}=await openOwnedSsh(gui,ssh);
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  fixture.captureSafe=true;
  gui.stage='owned IME Chat composer';
  await workspaceAction(gui,'Transcript');
  const draft=await browser.$('form.chat-composer textarea');await draft.waitForDisplayed();
  await composePinyin(gui,browser,()=>draft.click());
  await browser.waitUntil(async()=>(await draft.getValue())===IME_TEXT,{timeout:5000,timeoutMsg:'Chat composer draft was not the committed Pinyin'});
  await delay(1000);
  expect(await draft.getValue()).toBe(IME_TEXT);
  expect(await gui.appOwner()).toEqual(owner);expect(gui.connections).toBe(0);
  await workspaceAction(gui,'Terminal');await terminal.waitForDisplayed();
  await disconnectOwnedSsh(gui,terminal);
},180_000);
