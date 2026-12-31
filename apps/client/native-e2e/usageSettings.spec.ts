import {expect,it} from 'vitest';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {NativeGui} from './fixture';
import {openOwnedSsh,ownedCompanionSsh,ownedSshGui,withUiState,workspaceAction} from './sshUi';

const fixture=ownedSshGui();
const RECORDED='2020-01-02T03:04:05Z';
/** What the host's `ai-usagebar` reports; the app reads it through the real companion. */
const quota=(percent:number,fetched:Date,plan?:string)=>JSON.stringify({schema_version:1,primary:'openai',entries:[{id:'openai',display_name:'Owned quota',short_name:'own',plan,status:'ready',stale:false,fetched_at:fetched.toISOString(),
  sections:[{type:'metric',label:'Weekly',value:`${percent} of 100`,percent,headline:'percent',reading:'used'}]}]});
/** One Claude response recorded long ago; Claude Code records no context window. */
const transcriptOf=(usage:Record<string,number>)=>JSON.stringify({type:'assistant',uuid:'a1',sessionId:'owned-usage',timestamp:RECORDED,
  message:{id:'m1',role:'assistant',content:[{type:'text',text:'owned'}],usage}})+'\n';
const COUNTERS={input_tokens:120,output_tokens:12,cache_read_input_tokens:40};

it('shows dated, refreshable and unknown usage from a real host and keeps the host usage settings independent',async()=>{
  const {ssh}=await ownedCompanionSsh(fixture,undefined,{tmux:true,commands:{'ai-usagebar':'#!/bin/sh\necho read >>"$XDG_CONFIG_HOME/quota.reads"\nexec /usr/bin/cat "$XDG_CONFIG_HOME/quota.json"\n'}});
  const report=join(ssh.directory,'config/quota.json'),transcript=join(ssh.directory,'.claude/projects/owned-usage/usage.jsonl');
  await mkdir(join(ssh.directory,'config/lazysh'),{mode:0o700});
  await writeFile(join(ssh.directory,'config/lazysh/account-usage.toml'),'[context]\nenabled=false\n[notifications]\nenabled=false\n',{mode:0o600});
  await mkdir(join(ssh.directory,'.claude/projects/owned-usage'),{recursive:true,mode:0o700});
  await writeFile(transcript,transcriptOf({...COUNTERS,cache_creation_input_tokens:8}),{mode:0o600});
  const first=new Date();
  await writeFile(report,quota(42,first,'Owned plan'));

  const gui=fixture.gui=await NativeGui.start(),{browser}=await openOwnedSsh(gui,ssh);
  fixture.captureSafe=true;
  const shown=(label:string)=>browser.execute((label:string)=>Array.from(document.querySelectorAll(`section[aria-label="${label}"]`)).find(node=>node.getClientRects().length)?.textContent??'',label);
  const shows=(label:string,...texts:string[])=>browser.waitUntil(async()=>{
    const text=await shown(label);return texts.every(expected=>text.includes(expected));
  },{timeout:30_000,timeoutMsg:`${label} did not show ${texts.join(', ')}`}).catch(async error=>{throw new Error(`${error.message}; it shows ${await shown(label)}`);});
  const times=(label:string)=>browser.execute((label:string)=>Array.from(document.querySelectorAll(`section[aria-label="${label}"] time`),node=>node.getAttribute('datetime')),label);
  /** The value beside a term of the usage inspector. */
  const value=(term:string)=>browser.execute((term:string)=>Array.from(document.querySelectorAll('section[aria-label="Recorded token usage"] dt')).find(node=>node.textContent===term)?.nextElementSibling?.textContent,term);
  const usage=async()=>browser.$('section[aria-label="Recorded token usage"]');
  const click=async(scope:string,button:string)=>{const found=await (await browser.$(scope)).$(`button=${button}`);await found.waitForClickable({timeout:20_000});await found.click();};
  const account='section[aria-label="AI account usage"]',inspector='section[aria-label="Recorded token usage"]',settings='section[aria-label="Host companion settings"]';
  const hostFile=async(name:string)=>JSON.parse(await readFile(join(ssh.directory,'state',name),'utf8'));
  /** How often the host has run its account usage helper. */
  const quotaReads=async()=>(await readFile(join(ssh.directory,'config/quota.reads'),'utf8')).split('\n').length-1;

  /** The usage page starts empty each time it is opened, so the inspected path is typed again. */
  const openUsage=async()=>{
    const back=await browser.$('button[aria-label="Return to terminal"]');if(await back.isDisplayed())await back.click();
    const chip=await browser.$('button[aria-label="Open AI account usage"]');await chip.waitForClickable({timeout:30_000});await chip.click();
    const path=await (await usage()).$('input[placeholder="/host/session.jsonl"]');await path.waitForDisplayed({timeout:20_000});await path.setValue(transcript);
  };
  const failed=async()=>(await (await usage()).$('[role="alert"]')).waitForDisplayed({timeout:20_000});

  await withUiState(gui,async()=>{
    gui.stage='account quota with its timestamp';
    await openUsage();
    await shows('AI account usage','Owned plan','Latest account data','42%');
    expect(await times('AI account usage')).toEqual([first.toISOString()]);

    gui.stage='account quota manual refresh';
    const second=new Date(first.getTime()+1000);
    await writeFile(report,quota(57,second,'Owned plan'));
    await click(account,'Refresh');
    await shows('AI account usage','57%');
    expect(await times('AI account usage')).toEqual([second.toISOString()]);

    gui.stage='old and unreported account data';
    await writeFile(report,quota(58,new Date(RECORDED)));
    await click(account,'Refresh');
    await shows('AI account usage','Plan not reported','Stale account data','58%');

    gui.stage='old recorded usage and unknown remaining context';
    await click(inspector,'Inspect usage');
    await shows('Recorded token usage','Stale report','Stale record');
    expect(await value('Recorded context tokens')).toBe('180');
    expect(await value('Recorded context window')).toBe('Unknown');
    expect(await value('Recorded context remaining')).toBe('Unknown');
    expect(await value('Context remaining')).toBe('Unknown');

    gui.stage='recorded usage manual refresh with a missing counter';
    await writeFile(transcript,transcriptOf(COUNTERS));
    await click(inspector,'Refresh usage');
    await browser.waitUntil(async()=>await value('Cache write tokens')==='Unknown',{timeout:20_000,timeoutMsg:'The missing counter was not shown as unknown'});
    expect(await value('Input tokens')).toBe('120');
    // A missing counter leaves no context sum to show.
    expect(await value('Recorded context tokens')).toBeNull();

    gui.stage='independent host settings';
    const agents=await browser.$('.workspace-navigation-modes button[aria-label="Agents navigation"]');await agents.waitForEnabled({timeout:20_000});await agents.click();
    const activity=await browser.$('button=Activity');await activity.waitForClickable({timeout:20_000});await activity.click();
    const openSettings=async()=>{
      const setup=await (await browser.$('section.agent-panel')).$('button=Agent hook setup');await setup.waitForClickable({timeout:30_000});await setup.click();
      await (await browser.$(settings)).waitForDisplayed({timeout:30_000});
    };
    const closeSettings=async()=>{await (await browser.$('button[aria-label="Close Preferences"]')).click();await (await browser.$(settings)).waitForDisplayed({reverse:true});};
    const turnOff=async(label:string,save:string,saved:string)=>{
      // Each group of switches appears once the host has answered its own read.
      const field=await (await browser.$(settings)).$(`label*=${label}`);await field.waitForExist({timeout:30_000});
      const box=await field.$('input');await box.waitForClickable({timeout:20_000});await box.click();
      await click(settings,save);await shows('Host companion settings',saved);
    };
    await openSettings();
    await turnOff('Transcript discovery','Save host settings','Host settings saved for new operations.');
    await turnOff('Port scanning from the app','Save feature switches','Host settings saved for new operations.');
    await turnOff('nested','Save notification switches','Notification switches saved for new events.');
    expect(await hostFile('settings.json')).toMatchObject({revision:1,transcriptDiscoveryEnabled:false,recordedUsageEnabled:true,deviceToolsEnabled:true});
    expect(await hostFile('host-features.json')).toMatchObject({revision:1,portScanEnabled:false,simulatorStreamingEnabled:true});
    await closeSettings();

    gui.stage='settings apply to the next operation without a restart';
    await openUsage();
    await click(inspector,'Find usage transcripts');
    await failed();
    // Discovery is off; inspecting a named transcript has its own switch.
    await click(inspector,'Inspect usage');
    await shows('Recorded token usage','Stale report');
    await (await (await usage()).$('[role="alert"]')).waitForExist({reverse:true});
    await agents.click();
    await openSettings();
    await turnOff('Recorded usage inspection','Save host settings','Host settings saved for new operations.');
    await closeSettings();
    await openUsage();
    await click(inspector,'Inspect usage');
    await failed();
    // The account quota has its own switch and keeps answering.
    await writeFile(report,quota(61,new Date(),'Owned plan'));
    await click(account,'Refresh');
    await shows('AI account usage','61%','Latest account data');

    gui.stage='account quota switch stops account usage reads';
    await agents.click();
    await openSettings();
    // sshd can refuse one of the panel's concurrent reads a session (#5797); Refresh host settings reads it again.
    await browser.waitUntil(async()=>{
      const text=await shown('Host companion settings');
      if(text.includes('Allow account usage reads on this host'))return true;
      const refresh=await (await browser.$(settings)).$('button=Refresh host settings');
      if(text.includes('Failed to open channel')&&await refresh.isEnabled())await refresh.click();
      return false;
    },{timeout:30_000,interval:2_000,timeoutMsg:'The account usage switch was not offered'});
    await turnOff('Allow account usage reads on this host','Save account usage switch','Account usage switch saved for new reads.');
    expect(await hostFile('usage-collection.json')).toMatchObject({revision:1,accountQuotaEnabled:false});
    await closeSettings();
    await openUsage();
    await writeFile(report,quota(77,new Date(),'Owned plan'));
    const reads=await quotaReads();
    expect(reads).toBeGreaterThan(0);
    await click(account,'Refresh');
    await shows('AI account usage','This host does not allow account usage reads');
    expect(await quotaReads()).toBe(reads);
    expect(await shown('AI account usage')).not.toContain('77%');

    gui.stage='port scan obeys the host switch';
    await workspaceAction(gui,'Preview');
    const discover=await browser.$('button=Discover listeners');await discover.waitForClickable({timeout:20_000});await discover.click();
    await browser.waitUntil(()=>browser.execute(()=>document.body.textContent?.includes('Port scanning is turned off on this host')),{timeout:20_000,timeoutMsg:'The port scan switch was not reported'});
  });
},180_000);
