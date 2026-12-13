import {expect,it} from 'vitest';
import {copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HerdrReportingAgent,ReportingAgent,TmuxReportingAgent} from './reportingAgent';
import {ownedSshGui} from './sshUi';

const fixture=ownedSshGui();

it.each(['tmux','guarded Herdr'] as const)('uploads an image and sends its host path once to the bound %s agent',async kind=>{
  const agent=await (kind==='tmux'?TmuxReportingAgent.start(fixture):HerdrReportingAgent.start(fixture)),{browser,gui}=agent;
  await agent.type('first question');
  await browser.waitUntil(async()=>(await agent.submitted()).length===1,{timeout:20_000});
  await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Agent"]`)).click();
  const view=await browser.$('section.agent-view:not([hidden])');await view.waitForDisplayed({timeout:20_000});
  await browser.waitUntil(async()=>(await view.getText()).includes('Answered: first question'),{timeout:30_000});
  const draft=await view.$('textarea[aria-label="Draft for this terminal"]');
  await draft.setValue('Describe ');
  await (await view.$('button[aria-label="Add attachment"]')).click();
  await (await browser.$('button=Choose file')).waitForDisplayed({timeout:5000});
  const image=join(gui.directory,'theme-qr.png');
  await copyFile(fileURLToPath(new URL('../src-tauri/fixtures/theme-qr.png',import.meta.url)),image);
  // The hidden picker is intentionally inert to pointer input. Expose just its control for WebDriver's
  // interactability check; WebDriver still supplies the file, and the real upload/delivery handle it.
  const picker='section.agent-view:not([hidden]) input[aria-label="Choose attachment"]';
  const originalStyle=await browser.execute((selector:string)=>{
    const input=document.querySelector<HTMLInputElement>(selector);
    if(!input || input.type!=='file' || input.disabled)throw new Error('Owned attachment picker unavailable');
    const style=input.getAttribute('style');
    Object.assign(input.style,{position:'fixed',top:'10px',left:'10px',width:'10px',height:'10px',opacity:'1',pointerEvents:'auto',zIndex:'1000'});
    return style;
  },picker);
  try {await (await browser.$(picker)).setValue(image);}
  finally {await browser.execute((selector:string,style:string|null)=>{
    const input=document.querySelector(selector);
    if(input)style===null?input.removeAttribute('style'):input.setAttribute('style',style);
  },picker,originalStyle);}
  await browser.waitUntil(async()=>(await draft.getValue()).includes('[Image #1]'),{timeout:30_000,timeoutMsg:'The uploaded image did not appear in the draft'});
  const send=await view.$('button[aria-label="Send to the agent"]');
  await browser.waitUntil(()=>send.isEnabled(),{timeout:20_000});await send.click();
  await browser.waitUntil(async()=>(await agent.submitted()).length===2,{timeout:30_000,timeoutMsg:'The image prompt did not reach the agent'});
  const submitted=await agent.submitted();
  const match=/^Describe '(\/tmp\/lazysh-[a-f0-9]+-theme-qr\.png)'\s*$/.exec(submitted[1]);
  if(!match){
    const recentKeys=(await agent.keys()).slice(-64).filter(key=>/^\d{1,3}$/.test(key));
    throw new Error(`Owned ${kind} attachment prompt mismatch. The receiver submitted ${JSON.stringify(submitted[1]?.slice(0,256))}. Recent pane key codes: ${recentKeys.join(' ')}`);
  }
  expect(await readFile(join(agent.ssh.directory,'namespace-root',match[1]))).toEqual(await readFile(image));
  await browser.waitUntil(async()=>await draft.getValue()==='' && (await view.getText()).includes('Answered: Describe') && !await (await view.$('.agent-composer-receipt')).isDisplayed(),{timeout:30_000,timeoutMsg:'The delivered image prompt did not settle from the agent transcript'});
  await (await browser.$(`${ReportingAgent.switcher} button[aria-label="Terminal"]`)).click();
  await agent.terminal.waitForDisplayed({timeout:20_000});
  const painted=`> ${submitted[1].trimEnd()}`;
  await browser.waitUntil(async()=>(await agent.terminal.getText()).includes(painted),{timeout:20_000,timeoutMsg:'The image prompt did not appear in the terminal'});
  expect((await agent.terminal.getText()).split(painted)).toHaveLength(2);
  await agent.expectSubmitted(['first question',submitted[1]]);
  if(kind==='guarded Herdr')await agent.pane(); // The other owned receiver must have received no bytes.
},180_000);
