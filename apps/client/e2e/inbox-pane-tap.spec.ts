import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';

type Kind='tmux'|'rmux'|'zellij'|'herdr';
type Call={command:string;args:Record<string,unknown>};
declare global {interface Window {tapFixture:{calls:Call[]}}}

const MOVES=['tmux_action','zellij_action','herdr_action'];
const moves=(page:Page)=>page.evaluate(names=>window.tapFixture.calls.filter(call=>names.includes(call.command)),MOVES);
/** What a report of the companion carries: `paneId` and, for tmux and rmux, the server it ran on. */
const tap=(page:Page,detail:Record<string,unknown>)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('lazysh-inbox-open',{detail:{sessionId:'tap-display',...detail}})),detail);

/** A display restored onto a multiplexer server, whose commands the fixture records; a notification tap arrives as the app's own `lazysh-inbox-open` event. */
async function open(page:Page,kind:Kind,tmuxServer?:string,plainTab=false) {
  await installNativeBridge(page);
  await page.addInitScript(({kind,tmuxServer,plainTab})=>{
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'box',attached:{kind,name:'work',...(tmuxServer?{tmuxServer}:{})}},...(plainTab?[{hostId:'box'}]:[])]));
    localStorage.setItem('lazysh.preferences.v1',JSON.stringify({version:1,appTheme:'forest',theme:'forest'}));
    const MOVES_IN_PAGE=['tmux_action','zellij_action','herdr_action'];
    const fixture={calls:[] as Call[]};window.tapFixture=fixture;
    window.nativeFixtureInvoke=async(command,args={})=>{
      const answers:Record<string,unknown>={
        list_hosts:[{id:'box',name:'Agent box',hostname:'box.invalid',port:22,username:'dev',fingerprint:'SHA256:fixture',credentialsStored:true}],
        local_capability:{available:false,reason:'Tap fixture'},apple_status_capability:{available:false,reason:'Tap fixture'},
        agent_snapshot:{schemaVersion:1,sessions:[]},transport_capabilities:{mosh:false,et:false},connect:{sessionId:'tap-shell'}};
      if(command in answers)return answers[command];
      if(command.startsWith('plugin:event|'))return 1;
      if(command==='multiplexer_tree')return {tmuxAvailable:true,herdrAvailable:true,zellijAvailable:true,tools:[{kind,version:'9',support:'full',missing:[]}],sessions:[]};
      if(command==='attach_multiplexer'||command==='attach_tmux'){(args.events as {onmessage:(event:unknown)=>void}).onmessage({type:'data',data:Array.from(new TextEncoder().encode('dev@box:~$ '))});return {sessionId:'tap-display'};}
      fixture.calls.push({command,args});
      if(command==='herdr_tree')return {workspaces:[],tabs:[],panes:[{pane_id:'w3V:p1'}]};
      if(command==='zellij_tabs')return [];
      if(command==='multiplexer_sessions')return [{name:'work'}];
      if(command==='tmux_jump_snapshot')return {generation:'g'.repeat(36),current:{sessionId:'$1',windowId:'@1'},sessions:[{id:'$1',name:'work',restoreName:'work',windows:[{id:'@1',index:0,name:'deploy'}]}]};
      if(MOVES_IN_PAGE.includes(command)||['resize','ack_output','disconnect','write_stdin','probe_connections','cancel_credential_auth','has_credentials','adopt_session'].includes(command))return;
      throw new Error(`Tap fixture does not provide ${command}`);
    };
  },{kind,tmuxServer,plainTab});
  await page.goto('/');
  await page.locator('.workspace-restore').getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(page.locator('.terminal-canvas:visible .xterm-screen')).toBeVisible();
}

test('tmux: a tap focuses the pane of the attached server only, and the session still opens',async({page})=>{
  await open(page,'tmux','agents');
  await tap(page,{paneId:'%7',paneServer:'tmux:agents'});
  await expect.poll(()=>moves(page)).toEqual([{command:'tmux_action',args:{sessionId:'tap-display',action:{type:'selectPane',target:'%7'},tmuxServer:'agents'}}]);
  // The same %7 of another server is not this terminal's pane: nothing is selected.
  await tap(page,{paneId:'%7',paneServer:'tmux:work'});
  await tap(page,{paneId:'%7',paneServer:'rmux:agents'});
  await tap(page,{paneId:'%8',paneServer:'tmux:agents'});
  await expect.poll(async()=>(await moves(page)).map(call=>(call.args.action as {target:string}).target)).toEqual(['%7','%8']);
});

test('rmux: a tap focuses the pane through the rmux binary of the attached server',async({page})=>{
  await open(page,'rmux','agents');
  await tap(page,{paneId:'%3',paneServer:'rmux:agents'});
  await expect.poll(()=>moves(page)).toEqual([{command:'tmux_action',args:{sessionId:'tap-display',action:{type:'selectPane',target:'%3'},tmuxServer:'agents',kind:'rmux'}}]);
  await tap(page,{paneId:'%3',paneServer:'tmux:agents'});
  await tap(page,{paneId:'%4',paneServer:'rmux:agents'});
  await expect.poll(async()=>(await moves(page)).map(call=>(call.args.action as {target:string}).target)).toEqual(['%3','%4']);
});

test('zellij: a tap focuses the pane of the attached session only',async({page})=>{
  await open(page,'zellij');
  await tap(page,{paneId:'zellij:work:12'});
  await expect.poll(()=>moves(page)).toEqual([{command:'zellij_action',args:{sessionId:'tap-display',name:'work',action:{type:'focusPane',pane:12}}}]);
  await tap(page,{paneId:'zellij:other:12'});
  await tap(page,{paneId:'zellij:work:13'});
  await expect.poll(async()=>(await moves(page)).map(call=>(call.args.action as {pane:number}).pane)).toEqual([12,13]);
});

test('herdr: a tap focuses the pane of the attached server while it exists',async({page})=>{
  await open(page,'herdr');
  await tap(page,{paneId:'herdr:work:w3V:p1'});
  await expect.poll(()=>moves(page)).toEqual([{command:'herdr_action',args:{sessionId:'tap-display',name:'work',action:{type:'focusPane',target:'w3V:p1'}}}]);
  // A pane that is gone and a pane of another server are left alone.
  await tap(page,{paneId:'herdr:work:w3V:p2'});
  await tap(page,{paneId:'herdr:default:w3V:p1'});
  await tap(page,{paneId:'herdr:work:w3V:p1'});
  await expect.poll(async()=>(await moves(page)).length).toBe(2);
});

test('a report collected over another tab of the host opens the tab that holds its pane',async({page})=>{
  await open(page,'tmux','agents',true);
  const tabs=page.locator('.session-tabs [role=tab]');
  await expect(tabs).toHaveCount(2);
  await tabs.nth(1).click();
  // The monitor reads each host once, so its row can name the plain shell tab.
  await tap(page,{sessionId:'tap-shell',paneId:'%7',paneServer:'tmux:agents'});
  await expect.poll(()=>moves(page)).toEqual([{command:'tmux_action',args:{sessionId:'tap-display',action:{type:'selectPane',target:'%7'},tmuxServer:'agents'}}]);
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected','true');
  // A companion that names no server is never carried to another tab: the reporting tab opens.
  await tap(page,{sessionId:'tap-shell',paneId:'%8'});
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
  expect(await moves(page)).toHaveLength(1);
});
