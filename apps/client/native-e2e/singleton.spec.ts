import {afterEach,expect,it} from 'vitest';
import {mkdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {NativeGui} from './fixture';
import {typeText} from './sshUi';
import {modifiedRepository,reviewLocalFilesAndDiff} from './localReview';

let fixture:NativeGui|undefined;
afterEach(async context=>{
  const owned=fixture;fixture=undefined;if(!owned)return;
  if(context.task.result?.state==='fail')try{await owned.screenshot();}catch{console.error('Owned GUI screenshot unavailable');}
  await owned.stop();
});

it('hands actual secondary argv to the original GUI, preserves a manual password, and admits the next explicit request',async()=>{
  fixture=await NativeGui.start();const browser=fixture.browser!;
  const primary=await browser.$('button[aria-label="Connect to Primary GUI host"]');
  await primary.waitForDisplayed({timeout:30_000});await primary.click();
  const manual=await browser.$('[role="dialog"][aria-label="Connect to Primary GUI host"]');await manual.waitForDisplayed();
  const password=await manual.$('input[type="password"]');await password.setValue('synthetic-manual-value');
  const owner=await fixture.appOwner();
  await fixture.secondary(['--host','gui-selected']);
  expect(await fixture.appOwner()).toEqual(owner);
  expect(await manual.isDisplayed()).toBe(true);expect(await password.getValue()).toBe('synthetic-manual-value');
  fixture.stage='manual dialog cancellation';
  await (await manual.$('button=Cancel')).click();
  const selected=await browser.$('[role="dialog"][aria-label="Connect to Selected GUI host"]');await selected.waitForDisplayed({timeout:20_000});
  expect(await (await selected.$('input[type="password"]')).getValue()).toBe('');
  expect(fixture.connections).toBe(0);
  fixture.stage='selected host cancellation';
  await (await selected.$('button=Cancel')).click();await selected.waitForDisplayed({reverse:true});
  expect(fixture.connections).toBe(0);
  fixture.stage='second explicit mux launch';
  await fixture.secondary(['--host=gui-selected','--mux=tmux:owned-gui-server']);
  const next=await browser.$('[role="dialog"][aria-label="Connect to Selected GUI host"]');await next.waitForDisplayed({timeout:20_000});
  expect(await next.getText()).toContain('Mux launches use SSH for their control connection. The saved host transport is unchanged.');
  expect(await fixture.appOwner()).toEqual(owner);expect(fixture.connections).toBe(0);
});

it('opens a caller-relative literal directory in the original GUI and observes the real shell cwd',async()=>{
  fixture=await NativeGui.start();const browser=fixture.browser!;
  await (await browser.$('button[aria-label="Connect to Primary GUI host"]')).waitForDisplayed({timeout:30_000});
  const name="workspace 世界 '$(printf NO);";
  const caller=join(fixture.directory,'caller');
  const path=join(caller,name);await mkdir(path,{recursive:true});
  await expect(fixture.secondary(['--dir',name],join(fixture.directory,'..'))).rejects.toThrow('within the owned fixture');
  const expected=await realpath(path),owner=await fixture.appOwner();
  fixture.stage='warm relative directory launch';
  await fixture.secondary(['--dir',name],caller);
  const terminal=await browser.$('.terminal-canvas .xterm-screen');await terminal.waitForDisplayed({timeout:20_000});
  expect(await fixture.appOwner()).toEqual(owner);
  // Keys typed before the shell has started and printed its prompt can be lost, so the case waits for that, then types, and a failure shows what the terminal held.
  let shown='';
  await browser.waitUntil(async()=>{shown=await terminal.getText();return shown.trim().length>0;},{timeout:20_000,timeoutMsg:'Owned local shell printed no prompt'});
  await terminal.click();await typeText(browser,'pwd');
  await browser.waitUntil(async()=>(await terminal.getText()).trimEnd().endsWith('pwd'),{timeout:5_000,timeoutMsg:'Owned local shell did not echo pwd in order'});
  await browser.keys('\uE007');
  try {await browser.waitUntil(async()=>{shown=await terminal.getText();return shown.includes(expected);},{timeout:20_000});}
  catch {throw new Error(`Owned local shell cwd was not observed; terminal text ${JSON.stringify(shown.slice(-600))}; expected ${JSON.stringify(expected)}`);}
  expect(fixture.connections).toBe(0);
});

it('opens Files and the diff of a modified file from a local session without any SSH connection',async()=>{
  fixture=await NativeGui.start();const browser=fixture.browser!;
  await (await browser.$('button[aria-label="Connect to Primary GUI host"]')).waitForDisplayed({timeout:30_000});
  const repository=await modifiedRepository(fixture);
  fixture.stage='local terminal launch';
  await fixture.secondary(['--dir','local project'],join(fixture.directory,'home'));
  await (await browser.$('.terminal-canvas .xterm-screen')).waitForDisplayed({timeout:20_000});

  await reviewLocalFilesAndDiff(fixture,repository);
  expect(fixture.connections).toBe(0);
});
