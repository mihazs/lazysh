import {expect,it} from 'vitest';
import {copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReportingAgent,TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();

it('uploads an image and sends its host path once to the bound tmux agent',async()=>{
  const agent=await TmuxReportingAgent.start(fixture),{browser,gui}=agent;
  await agent.type('first question');
  await browser.waitUntil(async()=>(await agent.submitted()).length===1,{timeout:20_000});
  await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Agent"]`)).click();
  const view=await browser.$('section.agent-view:not([hidden])');await view.waitForDisplayed({timeout:20_000});
  await browser.waitUntil(async()=>(await view.getText()).includes('Answered: first question'),{timeout:30_000});
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  await draft.setValue('Describe ');
  await (await view.$('button[aria-label="Add attachment"]')).click();
  const image=join(gui.directory,'theme-qr.png');
  await copyFile(fileURLToPath(new URL('../src-tauri/fixtures/theme-qr.png',import.meta.url)),image);
  // WebDriver supplies the chosen file; upload and delivery use the real app and owned SSH server.
  await (await view.$('input[aria-label="Choose attachment"]')).setValue(image);
  await browser.waitUntil(async()=>(await draft.getValue()).includes('[Image #1]'),{timeout:30_000,timeoutMsg:'The uploaded image did not appear in the draft'});
  const send=await view.$('button[aria-label="Send to the agent"]');
  await browser.waitUntil(()=>send.isEnabled(),{timeout:20_000});await send.click();
  await browser.waitUntil(async()=>(await agent.submitted()).length===2,{timeout:30_000,timeoutMsg:'The image prompt did not reach the agent'});
  const submitted=await agent.submitted();
  const match=/^Describe '([^']+)'\s*$/.exec(submitted[1]);
  expect(match?.[1]).toMatch(/^\/tmp\/lazysh-[a-f0-9]+-theme-qr\.png$/);
  expect(await readFile(join(agent.ssh.directory,'namespace-root',match![1]))).toEqual(await readFile(image));
  await (await view.$('.agent-composer-receipt[data-state="sent"]')).waitForDisplayed({timeout:30_000,timeoutMsg:'The image prompt receipt did not become Sent'});
  await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Terminal"]`)).click();
  await agent.terminal.waitForDisplayed({timeout:20_000});
  const painted=`> ${submitted[1].trimEnd()}`;
  await browser.waitUntil(async()=>(await agent.terminal.getText()).includes(painted),{timeout:20_000,timeoutMsg:'The image prompt did not appear in the terminal'});
  expect((await agent.terminal.getText()).split(painted)).toHaveLength(2);
  await agent.expectSubmitted(['first question',submitted[1]]);
},180_000);
