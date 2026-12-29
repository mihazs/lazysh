import {expect,test,type Locator,type Page,type TestInfo} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';
import {setKeyboard} from './fixtures/softKeyboard';
import {swipe} from './fixtures/touchSwipe';

/**
 * The phone task map of docs/ux/phone-task-paths.md: how many taps or swipes each task takes from where the previous
 * one left off, whether its target is on screen without scrolling, and how much of the screen the terminal keeps.
 * A fresh phone (default settings), one saved SSH host with a stored credential, one Herdr server with two agents.
 */
declare global {interface Window {taskPaths:{rows:number;cols:number}}}
type Health='healthy'|'error';

async function install(page:Page,health:Health) {
  await installNativeBridge(page);
  await page.addInitScript(health=>{
    localStorage.setItem('lazysh.gestureTour.v1','999');
    window.taskPaths={rows:0,cols:0};
    const panes=['api','web'].map((name,index)=>({workspace_id:`w${index}`,tab_id:`w${index}:t1`,pane_id:`w${index}:p1`,terminal_id:`term-${index}`,cwd:`/srv/${name}`,agent_status:index?'idle':'working',focused:!index}));
    const tree={workspaces:panes.map((pane,index)=>({workspace_id:pane.workspace_id,label:pane.cwd.slice(5),focused:!index,agent_status:pane.agent_status})),
      tabs:panes.map(pane=>({workspace_id:pane.workspace_id,tab_id:pane.tab_id,label:'agent',number:1,focused:pane.focused,agent_status:pane.agent_status})),panes,
      agents:panes.map(pane=>({terminal_id:pane.terminal_id,workspace_id:pane.workspace_id,tab_id:pane.tab_id,pane_id:pane.pane_id,name:null,agent:'claude',agent_status:pane.agent_status}))};
    const fail=()=>{throw {kind:'ssh_error',message:'Synthetic companion unavailable'};};
    window.nativeFixtureInvoke=async(command,args={})=>{
      if(command.startsWith('plugin:event|'))return 1;
      if(command.startsWith('plugin:'))return;
      if(command==='list_hosts')return [{id:'build',name:'Build box',hostname:'build.invalid',port:22,username:'dev',fingerprint:'SHA256:fixture',credentialsStored:true}];
      if(command==='local_capability'||command==='apple_status_capability')return {available:false,reason:'Synthetic'};
      if(command==='transport_capabilities')return {mosh:true,et:false};
      if(command==='has_credentials')return true;
      if(command==='connect'){const channel=args.events as {onmessage:(event:unknown)=>void};setTimeout(()=>channel.onmessage({type:'data',data:[...new TextEncoder().encode('dev@build:~$ ')]}),50);return {sessionId:'ssh-1'};}
      if(command==='resize'){window.taskPaths={rows:Number(args.rows),cols:Number(args.cols)};return;}
      if(command==='multiplexer_tree')return {tmuxAvailable:false,herdrAvailable:true,zellijAvailable:false,tools:[{kind:'herdr',version:'0.9.3',support:'full',missing:[]}],sessions:[]};
      if(command==='multiplexer_sessions')return health==='error'?fail():[{name:'main'}];
      if(command==='herdr_tree')return tree;
      if(command==='agent_snapshot')return health==='error'?fail():{schemaVersion:1,sessions:[{sessionId:'report-1',agent:'Claude Code',project:'/srv/api',state:'working',updatedAt:new Date().toISOString(),summary:'Implement parser',paneId:null,eventCount:1}]};
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(['ack_output','disconnect','write_stdin','probe_connections','cancel_credential_auth'].includes(command))return;
      // Everything else (account usage, host browser, companion version) is a feature this host does not offer.
      throw {kind:'unsupported',message:`Synthetic host has no ${command}`};
    };
  },health);
}

const sidebar=(page:Page)=>page.getByRole('complementary',{name:'Hosts and connections',exact:true});
const tab=(page:Page,name:string)=>page.getByRole('navigation',{name:'Workspace navigation',exact:true}).getByRole('button',{name});
const back=(page:Page)=>page.getByRole('navigation',{name:'Tool navigation',exact:true}).getByRole('button',{name:'Return to terminal',exact:true});
const terminal=(page:Page)=>page.locator('.terminal-canvas .xterm-screen');
const view=(page:Page,name:string)=>expect(page.locator('.workspace-footer')).toHaveAttribute('data-view',name);

/** A finger swipe from the left edge: the default phone has no header, so this opens the navigation page. */
async function openMenu(page:Page) {
  // Edge swipes are ignored while a text field has focus and for a moment after typing.
  await page.evaluate(()=>(document.activeElement as HTMLElement|null)?.blur());
  await page.waitForTimeout(900);
  const {width,height}=page.viewportSize()!;
  await swipe(page,[2,height/2],[width*.8,height/2+4]);
  await expect.poll(()=>page.locator('.sidebar').evaluate(node=>Math.round(node.getBoundingClientRect().left))).toBe(0);
}

/** On screen as it arrives: visible, whole inside the viewport without scrolling, and no sideways page scroll. */
async function onScreen(page:Page,target:Locator,what:string) {
  await expect(target,what).toBeVisible();
  await expect.poll(()=>target.evaluate(node=>{
    const box=node.getBoundingClientRect();
    return box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth;
  }),what).toBe(true);
  return target;
}

/** Recorded rather than asserted, so a later layout that needs less scrolling stays green: whether a scroll came first. */
async function reachByScroll(page:Page,target:Locator,what:string) {
  await expect(target,what).toBeVisible();
  const covered=await target.evaluate(node=>{const box=node.getBoundingClientRect(),hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);return box.bottom>innerHeight||!node.contains(hit);});
  if(covered)await target.evaluate(node=>node.scrollIntoView({block:'center'}));
  await onScreen(page,target,what);
  return covered?'after a scroll':'on screen without scrolling';
}

type Row={path:string;steps:number;note?:string};
function recorder(page:Page,testInfo:TestInfo) {
  const rows:Row[]=[];
  return {
    add:(path:string,steps:number,note?:string)=>{rows.push({path,steps,...note?{note}:{}});},
    async done() {
      const {width,height}=page.viewportSize()!;
      console.log(`${testInfo.title} (${width}x${height})\n${rows.map(row=>`  ${row.path}: ${row.steps} step(s)${row.note?`, ${row.note}`:''}`).join('\n')}`);
      await testInfo.attach('task-paths.json',{body:JSON.stringify(rows,null,2),contentType:'application/json'});
    },
  };
}
/** The terminal's share of the screen height, with the grid the host was told. */
async function measure(page:Page) {
  await page.waitForTimeout(400);
  const height=page.viewportSize()!.height,grid=(await terminal(page).boundingBox())!;
  const {rows,cols}=await page.evaluate(()=>window.taskPaths);
  return {rows,cols,share:Math.round(grid.height/height*100),text:`terminal ${cols}x${rows}, ${Math.round(grid.height)} of ${height} px (${Math.round(grid.height/height*100)}%)`};
}

/** A stored credential connects from the host row; a host with something running then offers it in a sheet. */
async function connect(page:Page,health:Health) {
  await page.goto('/');
  await (await onScreen(page,page.getByRole('button',{name:'Open saved connection Build box'}),'the saved host on the start screen')).tap();
  await expect(page.getByLabel('Terminal keys',{exact:true})).toBeVisible();
  if(health==='healthy') {
    const sheet=page.getByRole('dialog',{name:'Open on this host',exact:true});
    await onScreen(page,sheet.getByRole('button',{name:/^main/}),'the session the host offers');
    const skip=await onScreen(page,sheet.getByRole('button',{name:'Skip',exact:true}),'Skip, without scrolling past the offers');
    // A stored credential leaves nothing to type, so no field may raise the keyboard.
    expect(await page.evaluate(()=>document.activeElement?.matches('input,textarea'))).toBe(false);
    await skip.tap();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>window.taskPaths.rows)).toBeGreaterThan(0);
}

async function leaveActivity(page:Page,map:ReturnType<typeof recorder>) {
  await (await onScreen(page,sidebar(page).getByRole('button',{name:'Return to terminal',exact:true}),'the way back')).tap();
  await view(page,'terminal');
  map.add('activity → terminal',1);
}

// The reference phone of the study, a narrow short one, and the reference one with everything 135% larger.
const screens=[['reference 393x852',393,852],['narrow 360x640',360,640],['large text 291x631 (393x852 at 135%)',291,631]] as const;

for(const [label,width,height] of screens)test.describe(label,()=>{
  test.use({viewport:{width,height},storageState:{cookies:[],origins:[]}});
  test.beforeEach(({},testInfo)=>{test.skip(testInfo.project.name!=='phone','These are the phone task paths.');});

  test('healthy host: connect, terminal, agents, activity, usage and tools',async({page},testInfo)=>{
    test.setTimeout(120_000);
    const map=recorder(page,testInfo);
    await install(page,'healthy');
    await connect(page,'healthy');
    const full=await measure(page);
    map.add('start screen → saved host → Skip → terminal',2,full.text);
    expect(full.share).toBeGreaterThanOrEqual(70);
    const screen=await terminal(page).elementHandle();

    await setKeyboard(page,true);
    await expect.poll(()=>page.evaluate(()=>window.taskPaths.rows)).toBeLessThan(full.rows);
    const typing=await measure(page);
    await onScreen(page,page.getByLabel('Terminal keys',{exact:true}),'the key bar above the keyboard');
    map.add('terminal with the keyboard up',0,typing.text);
    await setKeyboard(page,false);
    await expect.poll(()=>page.evaluate(()=>window.taskPaths.rows)).toBe(full.rows);

    await openMenu(page);
    await onScreen(page,sidebar(page).getByRole('button',{name:/api \/ agent/}),'the first live agent');
    map.add('terminal → first live Herdr agent',1);
    await sidebar(page).getByRole('button',{name:'Reported agent activity',exact:true}).tap();
    await onScreen(page,sidebar(page).getByRole('button',{name:'View Claude Code report for /srv/api'}),'the first recorded report');
    map.add('live agents → first recorded report',1);
    await leaveActivity(page,map);

    // A short phone drops the status row to give the terminal its height, so usage starts from the menu there.
    const short=height<=700;
    if(short)await openMenu(page);
    await (await onScreen(page,short?page.getByRole('button',{name:'Open usage from navigation'}):page.getByRole('button',{name:'Open AI account usage'}),'the usage shortcut')).tap();
    await view(page,'usage');
    await (await onScreen(page,back(page),'Back from usage')).tap();
    await view(page,'terminal');
    map.add('terminal → AI usage',short?2:1);
    map.add('AI usage → the same terminal',1);

    // Usage opened from Agents goes back to Agents, then one more step to the terminal.
    await openMenu(page);
    await page.getByRole('button',{name:'Open usage from navigation'}).tap();
    await view(page,'usage');
    await (await onScreen(page,page.getByRole('navigation',{name:'Tool navigation',exact:true}).getByRole('button',{name:'Back',exact:true}),'the way back to Agents')).tap();
    // Agents comes back on the section it was left on.
    await expect(sidebar(page).getByRole('button',{name:'View Claude Code report for /srv/api'})).toBeVisible();
    await sidebar(page).getByRole('button',{name:'Return to terminal',exact:true}).tap();
    await view(page,'terminal');
    map.add('Agents → AI usage → Agents',2);

    // A composer draft survives a visit to another view.
    await openMenu(page);
    await sidebar(page).getByRole('button',{name:'Compose'}).tap();
    const draft=page.getByRole('textbox',{name:'Compose text',exact:true});
    await draft.fill('unsent draft');
    await setKeyboard(page,true);
    await onScreen(page,draft,'the composer above the keyboard');
    await setKeyboard(page,false);
    await openMenu(page);
    await page.getByRole('button',{name:'Open usage from navigation'}).tap();
    await view(page,'usage');
    await back(page).tap();
    await view(page,'terminal');
    await expect(draft).toHaveValue('unsent draft');
    await openMenu(page);
    await sidebar(page).getByRole('button',{name:'Compose'}).tap();

    await openMenu(page);
    await tab(page,'Workspaces').tap();
    const tools=sidebar(page).getByRole('navigation',{name:'Workspace tools',exact:true});
    const opened=[['Files','files'],['Diff','diff'],['Preview','preview']] as const;
    // All three are on screen as the tab opens: the spaces list, which grows with the server, follows them.
    for(const [name] of opened)await onScreen(page,tools.getByRole('button',{name,exact:true}),`the ${name} tool as Workspaces opens`);
    for(const [name,shown] of opened) {
      const tool=tools.getByRole('button',{name,exact:true});
      await (await onScreen(page,tool,`the ${name} tool`)).tap();
      await view(page,shown);
      await (await onScreen(page,back(page),`Back from ${name}`)).tap();
      await view(page,'terminal');
      map.add(`terminal → ${name}`,3,'on screen without scrolling');
      map.add(`${name} → the same terminal`,1);
      if(name!=='Preview'){await openMenu(page);await tab(page,'Workspaces').tap();}
    }

    await openMenu(page);
    await tab(page,'Workspaces').tap();
    await reachByScroll(page,sidebar(page).locator('.herdr-navigation-row').filter({hasText:'web'}).first(),'the second space, below the tools');
    await openMenu(page);
    await tab(page,'Connections').tap();
    const settings=sidebar(page).getByRole('button',{name:'Preferences',exact:true});
    const below=await reachByScroll(page,settings,'Preferences');
    await settings.tap();
    const preferences=page.getByRole('dialog',{name:'Preferences',exact:true});
    await expect(preferences).toBeVisible();
    map.add('terminal → Preferences',3,below);

    // Every round trip kept the one terminal and its grid: nothing was reconnected or replaced.
    await page.keyboard.press('Escape');
    expect(await screen!.evaluate(node=>node.isConnected)).toBe(true);
    await map.done();
  });

  test('failing host: the agents and activity errors are on screen with the terminal one step away',async({page},testInfo)=>{
    const map=recorder(page,testInfo);
    await install(page,'error');
    await connect(page,'error');
    map.add('start screen → saved host → terminal',1);
    await openMenu(page);
    await onScreen(page,sidebar(page).getByText('Herdr discovery is unavailable.'),'why no agent is listed');
    await onScreen(page,sidebar(page).getByRole('button',{name:'Refresh Herdr tree'}),'the retry');
    map.add('terminal → live agents error',1);
    await sidebar(page).getByRole('button',{name:'Reported agent activity',exact:true}).tap();
    await onScreen(page,sidebar(page).getByRole('alert').first(),'why no activity is listed');
    map.add('live agents → activity error',1);
    await leaveActivity(page,map);
    await map.done();
  });
});
