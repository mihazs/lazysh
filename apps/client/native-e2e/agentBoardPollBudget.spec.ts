import {access,readdir,readFile,rename,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {expect,it} from 'vitest';
import {NativeGui} from './fixture';
import {until} from './tools';
import {cards,openActivity,report} from './agentBoardUi';
import {openOwnedSsh,ownedCompanionSsh,ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const panel='section.agent-panel:not([hidden])';
const setting=(name:string,fallback:number)=>Number(process.env[name]??fallback);
// One snapshot returns at most 50 reports: the app asks for `snapshot --limit 50`.
const reports=setting('LAZYSH_MEASURE_REPORTS',1),rtt=setting('LAZYSH_MEASURE_RTT_MS',0),long=setting('LAZYSH_MEASURE_LONG_SECONDS',0);
const tc=(...args:string[])=>execFileSync('tc',args,{encoding:'utf8'});

/** Asks shapeLink.sh to delay the SSH ports and waits until it has. */
async function shape(ports:number[]) {
  const file=process.env.LAZYSH_MEASURE_PORTS;
  if(!file)throw new Error('Run the case through native-e2e/shapeLink.sh');
  await writeFile(`${file}.new`,ports.join(' '));await rename(`${file}.new`,file);
  await until('shaped link',async()=>await access(`${file}.done`).then(()=>true,()=>undefined));
}
const sshBytes=()=>Number(/netem 30:[^\n]*\n\s*Sent (\d+) bytes/.exec(tc('-s','qdisc','show','dev','lo'))![1]);

/** CPU ticks (own and reaped children) and resident KiB of the app, its WebKit processes and the SSH servers with their companion commands. */
async function processes(app:number) {
  const all=(await Promise.all((await readdir('/proc')).filter(name=>/^\d+$/.test(name)).map(async name=>{
    try {
      const [stat,status]=await Promise.all([readFile(`/proc/${name}/stat`,'utf8'),readFile(`/proc/${name}/status`,'utf8')]);
      const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
      return {pid:Number(name),parent:Number(fields[1]),name:stat.slice(stat.indexOf('(')+1,stat.lastIndexOf(')')),
        ticks:fields.slice(11,15).reduce((sum,value)=>sum+Number(value),0),rss:Number(/VmRSS:\s+(\d+)/.exec(status)?.[1]??0)};
    } catch {return undefined;}
  }))).filter(value=>value!==undefined);
  const below=(root:number)=>{const found=new Set([root]);for(let grew=true;grew;){grew=false;for(const item of all)if(found.has(item.parent)&&!found.has(item.pid)){found.add(item.pid);grew=true;}}return all.filter(item=>found.has(item.pid));};
  const tree=below(app),total=(list:typeof all,key:'ticks'|'rss')=>list.reduce((sum,item)=>sum+item[key],0);
  const groups={app:tree.filter(item=>item.pid===app),webkit:tree.filter(item=>item.name.startsWith('WebKit')),ssh:below(process.pid).filter(item=>item.name.startsWith('sshd'))};
  return Object.fromEntries(Object.entries(groups).map(([name,list])=>[name,{ticks:total(list,'ticks'),rssKiB:total(list,'rss'),count:list.length}]));
}

it.skipIf(process.env.LAZYSH_MEASURE_ALL_HOSTS!=='1')('measures all-hosts updates over owned SSH connections',async()=>{
  const count=32;
  const image=await readFile(process.env.LAZYSH_TEST_AGENT_BIN!);
  const gui=fixture.gui=await NativeGui.start();
  const hosts:Awaited<ReturnType<typeof ownedCompanionSsh>>[]=[];
  for(let i=0;i<count;i++) {
    const host=await ownedCompanionSsh(fixture,image,{shellSeconds:7_200});hosts.push(host);
    for(let n=reports-1;n>=0;n--)await report(host.ssh,host.companion,`%${3+n}`,n?`poll-${i}-${n}`:`poll-${i}`,'/work/poll',{hook_event_name:'UserPromptSubmit'});
    await openOwnedSsh(gui,host.ssh,'ssh',undefined,undefined,`Owned poll host ${i}`);
  }
  fixture.captureSafe=true;
  const browser=gui.browser!;
  await openActivity(browser);
  await (await browser.$(`${panel} .agent-scope`).$('button=All hosts')).click();
  await browser.waitUntil(async()=>await cards(browser)===count*reports,{timeout:120_000,timeoutMsg:'The owned reports did not reach the board'});
  await shape(hosts.map(({ssh})=>ssh.port));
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
    expect(await gui.appOwner()).toEqual(owner);expect(await cards(browser)).toBe(count*reports);
    results.push({submission:submitted-started,total:shown-started,afterSubmission:shown-submitted,appCpuPercent:100*(used-before)/ticks/((shown-started)/1000)});
  }
  console.info('Owned host board update measurements',JSON.stringify({hosts:count,reports,rtt,results}));
  if(!long)return;
  // The same connections with the board shown, then hidden: the difference is what polling costs.
  for(const mode of ['agents','connections']) {
    await (await browser.$(`button[data-workspace-mode="${mode}"]`)).click();
    await delay(15_000);
    const before=await processes(owner.pid),bytes=sshBytes(),started=performance.now(),memory=[];
    do {
      await delay(Math.min(60_000,long*1000));
      const sample=await processes(owner.pid);memory.push([Math.round((performance.now()-started)/1000),sample.app.rssKiB,sample.webkit.rssKiB]);
    } while(performance.now()-started<long*1000);
    const after=await processes(owner.pid),seconds=(performance.now()-started)/1000;
    // A dropped connection would turn the window into an idle one.
    if(mode==='agents')expect(await cards(browser)).toBe(count*reports);
    console.info('Owned host board cost',JSON.stringify({board:mode==='agents'?'shown':'hidden',reports,rtt,seconds,sshBytesPerFiveSeconds:(sshBytes()-bytes)*5/seconds,
      cpuPercent:Object.fromEntries(Object.keys(before).map(name=>[name,100*(after[name].ticks-before[name].ticks)/ticks/seconds])),processes:after,memory}));
  }
},7_200_000);
