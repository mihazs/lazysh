import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';
import {workspaceControl} from './fixtures/workspaceControl';
import {openLocalFromConnections} from './fixtures/localTerminal';
import {touchscreen} from './fixtures/touchscreen';
import {herdrFixture,remoteMuxName} from '../src/test/multiplexerFixture';

type Call={command:string;args:Record<string,unknown>};
declare global { interface Window { localMuxCalls:Call[] } }
const shell='local:11111111-1111-4111-8111-111111111111';
const display='local:22222222-2222-4222-8222-222222222222';
const tools={files:true,repository:true,companion:false,tmux:true,herdr:false,zellij:false};
const sent=(page:Page,...commands:string[])=>page.evaluate(commands=>window.localMuxCalls.filter(call=>commands.includes(call.command)),commands);

/** Installs a native bridge whose local target reports `targetTools`; `local_connect` with an `attach` entry opens a second local terminal, as the native side does. */
async function installFixture(page:Page,targetTools:Record<string,boolean>,seed?:{workspace?:unknown[];tabStrip?:'on';targets?:{id:string;label:string;kind:string;tools:Record<string,boolean>}[];directoryLaunch?:{directoryReceipt:string;directoryMux:{kind:'tmux';tmuxServer:string}}}) {
  await installNativeBridge(page,undefined,{directoryLaunch:seed?.directoryLaunch});
  await page.addInitScript(({shell,display,targetTools,seed,herdrFixture})=>{
    window.localMuxCalls=[];
    if(seed?.workspace)localStorage.setItem('lazysh.workspace.v1',JSON.stringify(seed.workspace));
    if(seed?.tabStrip)localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,tabStrip:seed.tabStrip}));
    let snapshot={generation:'g'.repeat(36),current:{sessionId:'$1',windowId:'@1'},sessions:[{id:'$1',name:'work',restoreName:'work',windows:[{id:'@1',index:0,name:'agent'},{id:'@2',index:1,name:'compiler'}]}]};
    let opened=0;
    window.nativeFixtureInvoke=async(command,args)=>{
      if(command==='list_hosts')return [];
      if(command==='local_capability')return {available:true,reason:'Synthetic local fixture; no shell runs.',targets:seed?.targets??[{id:'default',label:'bash',kind:'posix',tools:targetTools}]};
      if(command==='local_connect'){
        window.localMuxCalls.push({command,args:{attach:args.attach,...(args.launchReceipt?{launchReceipt:args.launchReceipt}:{}),...(args.target?{target:args.target}:{})}});
        return {sessionId:args.attach?`${display}-${++opened}`:args.target?shell.replace(/1$/,'3'):shell};
      }
      if(command==='board_keep_awake_status')return {available:false,active:false,reason:'Synthetic',epoch:'0/11111111-1111-4111-8111-111111111111',ticket:1};
      if(command.startsWith('plugin:')||['local_resize','local_ack','local_write','local_disconnect'].includes(command))return;
      if(command==='account_usage')return {schemaVersion:1,state:'unavailable',source:null,report:null};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      window.localMuxCalls.push({command,args});
      if(command==='multiplexer_sessions' && args.kind==='herdr')return [{name:'dev'}];
      if(command==='herdr_tree')return {...herdrFixture,agents:[{terminal_id:'t9',pane_id:'w7:p9',workspace_id:'w7',tab_id:'w7:t8',agent_status:'working',agent:'codex',name:'local-codex'}]};
      if(command==='herdr_action')return;
      if(command==='multiplexer_tree'){
        if(targetTools.rmux)return {tmuxAvailable:false,rmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[{kind:'rmux',version:'0.10.0',support:'degraded',missing:['jump','confirmedInput']}],
          sessions:args.kind==='rmux'?[{id:'$1',name:'work',windows:[{id:'@1',index:0,name:'agent',active:true,panes:[]}]}]:[]};
        return {tmuxAvailable:targetTools.tmux,herdrAvailable:!!targetTools.herdr,zellijAvailable:false,tools:[...(targetTools.tmux?[{kind:'tmux',version:'3.4',support:'full',missing:[]}]:[]),...(targetTools.herdr?[{kind:'herdr',version:'0.9.5',support:'full',missing:[]}]:[])],
          sessions:targetTools.tmux?[{id:'$1',name:'work',windows:[{id:'@1',index:0,name:'agent',active:true,panes:[]}]}]:[]};
      }
      if(command==='tmux_jump_snapshot')return snapshot;
      if(command==='tmux_jump'){snapshot={...snapshot,generation:'h'.repeat(36),current:{sessionId:String(args.targetSessionId),windowId:String(args.windowId)}};return snapshot;}
      throw new Error(`Unexpected local multiplexer fixture command: ${command}`);
    };
  },{shell,display,targetTools,seed,herdrFixture});
}

test('a directory launch opens the requested local multiplexer picker',async({page})=>{
  const receipt='12345678-1234-4123-8123-123456789abc';
  await installFixture(page,tools,{directoryLaunch:{directoryReceipt:receipt,directoryMux:{kind:'tmux',tmuxServer:'work'}}});
  await page.goto('/');
  const manager=page.getByRole('region',{name:'Multiplexer workspaces',exact:true});
  await expect(manager.getByRole('button',{name:'Attach work',exact:true})).toBeVisible();
  expect(await sent(page,'local_connect')).toEqual([{command:'local_connect',args:{attach:undefined,launchReceipt:receipt}}]);
  expect(await sent(page,'multiplexer_tree')).toContainEqual(expect.objectContaining({args:{sessionId:shell,tmuxServer:'work'}}));
});

test('a missing requested multiplexer can return to the local terminal',async({page})=>{
  const receipt='12345678-1234-4123-8123-123456789abc';
  await installFixture(page,{...tools,tmux:false},{directoryLaunch:{directoryReceipt:receipt,directoryMux:{kind:'tmux',tmuxServer:'work'}}});
  await page.goto('/');
  await expect(page.getByText('tmux is not installed on this device. The local terminal remains available.')).toBeVisible();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(page.getByRole('region',{name:'Multiplexer workspaces',exact:true})).toHaveCount(0);
  await expect(page.locator('.xterm').first()).toBeVisible();
});

for(const companion of [false,true])test(`a local Herdr display can browse its own workspace with companion ${companion?'available':'absent'}`,async({page})=>{
  await installFixture(page,{...tools,herdr:true,companion},{workspace:[{local:true,attached:{kind:'herdr',name:'dev'}}]});
  await page.goto('/');await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect.poll(()=>sent(page,'local_connect')).toHaveLength(1);
  const navigation=page.getByRole('navigation',{name:'Workspace navigation'});
  if(companion && test.info().project.name==='desktop') {
    await navigation.getByRole('button',{name:'Agents navigation'}).click();
    await expect(page.getByRole('navigation',{name:'Agent sections'}).getByRole('button',{name:'Live Herdr agents'})).toBeVisible();
    await expect(page.getByRole('group',{name:'Live Herdr agents'}).getByText('local-codex')).toBeVisible();
    await page.getByRole('navigation',{name:'Agent sections'}).getByRole('button',{name:'Reported agent activity'}).click();
    await expect(page.getByText('No agent events yet.',{exact:true})).toBeVisible();
  }
  if(test.info().project.name==='phone')await page.keyboard.press('Control+Shift+W');
  else await navigation.getByRole('button',{name:'Workspaces',exact:true}).click();
  await expect(page.getByText(remoteMuxName,{exact:true})).toBeVisible();
  expect((await sent(page,'herdr_tree')).some(call=>call.args.sessionId===`${display}-1` && call.args.name==='dev')).toBe(true);
  await page.getByText(remoteMuxName,{exact:true}).click();
  await expect.poll(()=>sent(page,'herdr_action')).toEqual([{command:'herdr_action',args:expect.objectContaining({sessionId:`${display}-1`,name:'dev',action:{type:'focusWorkspace',target:'w7'}})}]);
});

for(const companion of [true,false])for(const shortcut of ['toolbar','gesture'] as const) {
  test(`local Agents ${shortcut} follows companion availability (${companion})`,async({page},testInfo)=>{
    await installFixture(page,{...tools,herdr:true,companion},{workspace:[{local:true,attached:{kind:'herdr',name:'dev'}}]});
    await page.addInitScript(()=>localStorage.setItem('lazysh.preferences.v1',JSON.stringify({
      version:1,autoHideToolbar:false,toolbar:['agents'],gestures:{up:'openAgents'},
    })));
    await page.goto('/');
    await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
    const canvas=page.locator('.terminal-canvas');
    const agents=page.getByRole('navigation',{name:'Agent sections'});
    await expect(canvas).toBeVisible();
    await expect(agents).toBeHidden();
    if(shortcut==='toolbar') {
      const key=page.locator('.terminal-keys').getByRole('button',{name:'Agents',exact:true});
      if(companion)await key.click({timeout:2500});
      else await expect(key).toBeDisabled();
    } else {
      const touch=await touchscreen(page,testInfo);
      const box=(await canvas.boundingBox())!;
      const x=box.x+box.width/2,y=box.y+box.height/2;
      await touch.gesture([{x:x-30,y},{x:x+30,y}],[{x:x-30,y:y-100},{x:x+30,y:y-100}]);
    }
    if(companion) {
      await expect(agents.getByRole('button',{name:'Live Herdr agents'})).toBeVisible();
      await expect(page.getByRole('group',{name:'Live Herdr agents'}).getByText('local-codex')).toBeVisible();
    } else await expect(agents).toBeHidden();
  });
}

test('a non-default local target does not use the default shell Herdr navigation',async({page})=>{
  const targetTools={...tools,herdr:true};
  await installFixture(page,targetTools,{workspace:[{local:true,target:'wsl:Ubuntu'}],targets:[
    {id:'default',label:'bash',kind:'posix',tools:targetTools},
    {id:'wsl:Ubuntu',label:'Ubuntu',kind:'wsl',tools:targetTools},
  ]});
  await page.goto('/');await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect.poll(()=>sent(page,'local_connect')).toHaveLength(1);
  const navigation=page.getByRole('navigation',{name:'Workspace navigation'});
  if(test.info().project.name==='phone')await page.keyboard.press('Control+Shift+W');
  else await navigation.getByRole('button',{name:'Workspaces',exact:true}).click();
  await expect(page.getByRole('button',{name:'Open session manager'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Herdr navigation'})).toHaveCount(0);
  expect(await sent(page,'herdr_tree','herdr_action')).toEqual([]);
});

test('a local session lists its tmux sessions, attaches one and jumps windows on the attached terminal',async({page})=>{
  await installFixture(page,tools);
  await page.goto('/');await openLocalFromConnections(page,test.info());
  await (await workspaceControl(page,'Sessions')).click();
  const manager=page.getByRole('region',{name:'Multiplexer workspaces',exact:true});
  await expect(manager.getByText('tmux 3.4 (Supported)')).toBeVisible();
  await manager.getByRole('button',{name:'Attach work',exact:true}).click();
  await expect(page.getByRole('tab',{name:/Local terminal \/ work/})).toHaveAttribute('aria-selected','true');
  // Discovery reads the shell the manager belongs to, then the attached terminal the way it reads any displayed session.
  expect([...new Set((await sent(page,'multiplexer_tree')).map(call=>call.args.sessionId))]).toEqual([shell,`${display}-1`]);
  expect(await page.evaluate(()=>window.localMuxCalls.filter(call=>call.command==='local_connect').map(call=>call.args))).toEqual([{attach:undefined},{attach:{kind:'tmux',name:'work'}}]);
  await (await workspaceControl(page,'Jump To')).click();
  const jump=page.locator('.workspace-navigation-content').getByRole('region');
  await jump.getByRole('button',{name:'1: compiler',exact:true}).click();
  await expect.poll(()=>sent(page,'tmux_jump')).toHaveLength(1);
  const [jumped]=await sent(page,'tmux_jump');
  expect(jumped.args).toMatchObject({sessionId:`${display}-1`,targetSessionId:'$1',windowId:'@2'});
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('lazysh.workspace.v1')!))).toEqual([{local:true},{local:true,attached:{kind:'tmux',name:'work'}}]);
});

test('a WSL session attaches a tmux session inside its distribution and the new terminal keeps that target',async({page})=>{
  await installFixture(page,tools,{workspace:[{local:true,target:'wsl:Ubuntu'}],targets:[
    {id:'default',label:'bash',kind:'posix',tools:{files:true}},
    {id:'wsl:Ubuntu',label:'Ubuntu (WSL)',kind:'wsl',tools},
  ]});
  await page.goto('/');await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect.poll(()=>sent(page,'local_connect')).toHaveLength(1);
  await (await workspaceControl(page,'Sessions')).click();
  await page.getByRole('region',{name:'Multiplexer workspaces',exact:true}).getByRole('button',{name:'Attach work',exact:true}).click();
  await expect(page.getByRole('tab',{name:/Local terminal \/ work/})).toHaveAttribute('aria-selected','true');
  expect((await sent(page,'local_connect')).map(call=>call.args)).toEqual([{attach:undefined,target:'wsl:Ubuntu'},{attach:{kind:'tmux',name:'work'},target:'wsl:Ubuntu'}]);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('lazysh.workspace.v1')!))).toEqual([{local:true,target:'wsl:Ubuntu'},{local:true,target:'wsl:Ubuntu',attached:{kind:'tmux',name:'work'}}]);
});

test('on Windows the Sessions view follows the target: tmux only in the WSL session',async({page})=>{
  await installFixture(page,tools,{workspace:[{local:true},{local:true,target:'wsl:Ubuntu'}],targets:[
    {id:'default',label:'cmd',kind:'windows',tools:{...tools,tmux:false}},
    {id:'wsl:Ubuntu',label:'Ubuntu (WSL)',kind:'wsl',tools},
  ]});
  await page.goto('/');await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect.poll(()=>sent(page,'local_connect')).toHaveLength(2);
  await page.getByRole('tab').first().click();
  await workspaceControl(page,'Dictate');
  await expect(page.getByRole('button',{name:'Sessions',exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('tab').last().click();
  await expect(page.getByRole('tab').last()).toHaveAttribute('aria-selected','true');
  await (await workspaceControl(page,'Sessions')).click();
  await expect(page.getByRole('region',{name:'Multiplexer workspaces',exact:true}).getByRole('button',{name:'Attach work',exact:true})).toBeVisible();
});

test('the toolbar opens attachments on a supported local tmux terminal',async({page})=>{
  await installFixture(page,{...tools,attachments:true},{workspace:[{local:true,attached:{kind:'tmux',name:'work'}}]});
  await page.goto('/');
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect.poll(()=>sent(page,'local_connect')).toEqual([{command:'local_connect',args:{attach:{kind:'tmux',name:'work',createIfMissing:false}}}]);
  const attach=page.locator('.terminal-keys:visible').getByRole('button',{name:'Attach',exact:true});
  await expect(attach).toBeEnabled();
  await attach.click();
  const attachments=page.getByRole('region',{name:'Host attachments'});
  await expect(attachments).toContainText('Saved on this device.');
  await expect(attachments.getByLabel('Choose attachment')).toBeAttached();
});

test('a local session whose target reports no multiplexer hides Sessions and says why',async({page})=>{
  await installFixture(page,{...tools,tmux:false});
  await page.goto('/');await openLocalFromConnections(page,test.info());
  await workspaceControl(page,'Dictate');
  await expect(page.getByRole('button',{name:'Sessions',exact:true})).toHaveCount(0);
  await expect(page.getByText("Sessions need tmux, rmux, Zellij or Herdr on this device's PATH. None was found.")).toBeVisible();
  expect(await sent(page,'multiplexer_tree','tmux_jump_snapshot')).toEqual([]);
});

test('a restored local tmux terminal shows its tab strip and a local Herdr terminal stays a plain terminal',async({page})=>{
  await installFixture(page,{...tools,herdr:true},{tabStrip:'on',workspace:[{local:true,attached:{kind:'tmux',name:'work'}},{local:true,attached:{kind:'herdr',name:'dev'}}]});
  await page.goto('/');
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  expect(await page.evaluate(()=>window.localMuxCalls.filter(call=>call.command==='local_connect').map(call=>call.args))).toEqual([{attach:{kind:'tmux',name:'work',createIfMissing:false}},{attach:{kind:'herdr',name:'dev',createIfMissing:false}}]);
  await page.getByRole('tab',{name:/Local terminal \/ work/}).click();
  await expect(page.getByRole('group',{name:'tmux tabs',exact:true}).locator('.mux-chip')).toHaveCount(2);
  await page.getByRole('tab',{name:/Local terminal \/ dev/}).click();
  await expect(page.getByRole('tab',{name:/Local terminal \/ dev/})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('group',{name:'herdr tabs',exact:true})).toHaveCount(0);
  await expect.poll(()=>sent(page,'herdr_tree','herdr_action')).toEqual([]);
});

test('a Linux local target with only rmux offers its sessions and attaches the chosen server',async({page})=>{
  await installFixture(page,{...tools,tmux:false,rmux:true});
  await page.goto('/');await openLocalFromConnections(page,test.info());
  await (await workspaceControl(page,'Sessions')).click();
  const manager=page.getByRole('region',{name:'Multiplexer workspaces',exact:true});
  await manager.getByRole('button',{name:'Browse rmux sessions',exact:true}).click();
  await manager.getByRole('button',{name:'Attach work',exact:true}).click();
  await expect(page.getByRole('tab',{name:/Local terminal \/ work/})).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>window.localMuxCalls.filter(call=>call.command==='local_connect').map(call=>call.args))).toEqual([{attach:undefined},{attach:{kind:'rmux',name:'work'}}]);
});
