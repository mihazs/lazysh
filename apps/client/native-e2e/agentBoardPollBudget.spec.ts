import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {expect,it} from 'vitest';
import {NativeGui} from './fixture';
import {cards,openActivity,report} from './agentBoardUi';
import {openOwnedSsh,ownedCompanionSsh,ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const panel='section.agent-panel:not([hidden])';

it.skipIf(process.env.LAZYSH_MEASURE_ALL_HOSTS!=='1')('measures all-hosts updates over owned SSH connections',async()=>{
  const count=32;
  const image=await readFile(process.env.LAZYSH_TEST_AGENT_BIN!);
  const gui=fixture.gui=await NativeGui.start();
  const hosts:Awaited<ReturnType<typeof ownedCompanionSsh>>[]=[];
  for(let i=0;i<count;i++) {
    const host=await ownedCompanionSsh(fixture,image);hosts.push(host);
    await report(host.ssh,host.companion,'%3',`poll-${i}`,'/work/poll',{hook_event_name:'UserPromptSubmit'});
    await openOwnedSsh(gui,host.ssh,'ssh',undefined,undefined,`Owned poll host ${i}`);
  }
  fixture.captureSafe=true;
  const browser=gui.browser!;
  await openActivity(browser);
  await (await browser.$(`${panel} .agent-scope`).$('button=All hosts')).click();
  await browser.waitUntil(async()=>await cards(browser)===count,{timeout:120_000,timeoutMsg:'The owned reports did not reach the board'});
  const owner=await gui.appOwner(),ticks=Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}));
  expect(ticks).toBeGreaterThan(0);
  const cpu=async()=>{
    const stat=await readFile(`/proc/${owner.pid}/stat`,'utf8'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
    return Number(fields[11])+Number(fields[12]);
  };
  const results=[];
  for(const tool of ['Bash','Read','Bash']) {
    const before=await cpu(),started=performance.now();
    await Promise.all(hosts.map(({ssh,companion},i)=>report(ssh,companion,'%3',`poll-${i}`,'/work/poll',{hook_event_name:'PreToolUse',tool_name:tool})));
    const submitted=performance.now();
    await browser.waitUntil(()=>browser.execute((selector:string,expected:number,name:string)=>Array.from(document.querySelectorAll(`${selector} .agent-row-summary`)).filter(node=>node.textContent?.trim()===name).length===expected,panel,count,tool),
      {timeout:120_000,interval:250,timeoutMsg:'The updated reports did not reach the board'});
    const shown=performance.now(),used=await cpu();
    expect(await gui.appOwner()).toEqual(owner);expect(await cards(browser)).toBe(count);
    results.push({submission:submitted-started,total:shown-started,afterSubmission:shown-submitted,appCpuPercent:100*(used-before)/ticks/((shown-started)/1000)});
  }
  console.info('Owned host board update measurements',JSON.stringify({hosts:count,results}));
},1_800_000);
