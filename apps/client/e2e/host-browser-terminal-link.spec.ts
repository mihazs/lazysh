import {expect,test,type Page,type TestInfo} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';
import {onAdapter,screenText,terminalBounds,terminalCell} from './fixtures/terminalState';
import {touchscreen} from './fixtures/touchscreen';
import {shrinkVisualViewport} from './fixtures/visualViewport';

/**
 * A URL printed in the terminal of the real app, on a host whose Host browser is on: its link menu offers Open on host,
 * choosing it shows the Host browser tool, starts it on that address and tells the user when the page does not load
 * (docs/host-browser.md, "Open in host browser"). The native bridge is a stand-in that records every command and
 * answers the relay's messages; the real relay and browsers are covered by host-browser-viewer.spec.ts and the agent's tests.
 */
type Call={command:string;args:Record<string,unknown>};
type Events={onmessage:(event:unknown)=>void};
declare global {interface Window {hostLink:{calls:Call[];session?:Events;relay:Uint8Array[]}}}

const url='https://example.invalid/a/b?q=1';
/** The relay's messages, framed as the app's bridge hands them: `1` and the JSON. */
const relayMessage=(message:object)=>Array.from(new TextEncoder().encode(JSON.stringify(message)));

async function openApp(page:Page) {
  await installNativeBridge(page);
  await page.addInitScript(()=>{
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'box',attached:{kind:'tmux',name:'agents',tmuxServer:'work'}}]));
    localStorage.setItem('lazysh.hostBrowserConfirmed.v1',JSON.stringify(['box']));
    window.hostLink={calls:[],relay:[]};
    window.nativeFixtureInvoke=async(command,args={})=>{
      if(command.startsWith('plugin:event|'))return 1;
      if(command==='list_hosts')return [{id:'box',name:'Agent box',hostname:'box.invalid',port:22,username:'dev',fingerprint:'SHA256:fixture',credentialsStored:true}];
      if(command==='local_capability'||command==='apple_status_capability')return {available:false,reason:'Host browser fixture'};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      if(command==='get_host_browser_settings')return {schemaVersion:1,revision:0,hostBrowserEnabled:true};
      window.hostLink.calls.push({command,args});
      if(command==='connect')return {sessionId:'native-1'};
      if(command==='attach_tmux'){window.hostLink.session=args.events as Events;return {sessionId:'native-2'};}
      if(command==='host_browser_start')return `browser-${window.hostLink.calls.filter(call=>call.command===command).length}`;
      // The relay answers the browser that started last (a development build starts and stops one first), then
      // nothing more: a pull waits until the tool is stopped.
      if(command==='host_browser_next'){
        const started=window.hostLink.calls.filter(call=>call.command==='host_browser_start').length;
        const next=args.browserId===`browser-${started}`?window.hostLink.relay.shift():undefined;
        if(next)return new Uint8Array(next).buffer;
        return new Promise(()=>{});
      }
      if(['host_browser_pause','host_browser_resume','host_browser_quality','host_browser_control','host_browser_stop','host_browser_ack','resize','ack_output','disconnect','write_stdin','probe_connections','cancel_credential_auth'].includes(command))return;
      if(command==='has_credentials')return false;
      throw new Error(`Host browser link fixture does not provide ${command}`);
    };
  });
  await page.goto('/');
  await page.locator('.workspace-restore').getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await expect(page.locator('.terminal-canvas')).toHaveCount(1);
  await page.evaluate(({url,text})=>window.hostLink.session!.onmessage({type:'data',data:[...new TextEncoder().encode(`\x1b[2J\x1b[Hsee ${url} now\r\nplain text\r\n${text}`)]}),{url,text:''});
  await expect.poll(()=>screenText(page)).toContain('see https://example.invalid');
}
const calls=(page:Page,command:string)=>page.evaluate(command=>window.hostLink.calls.filter(call=>call.command===command).map(call=>call.args),command);
const menu=(page:Page)=>page.getByRole('menu');
/** The link menu: a right click with a mouse, a long press with a finger. */
async function openMenu(page:Page,testInfo:TestInfo) {
  const target=await terminalCell(page,0,12);
  if(testInfo.project.name==='desktop'){
    await page.mouse.move(target.x,target.y);
    await page.mouse.click(target.x,target.y,{button:'right'});
  } else {
    const {send}=await touchscreen(page,testInfo);
    await send('touchStart',[target]);await page.waitForTimeout(650);await send('touchEnd',[]);
  }
  await expect(menu(page)).toBeVisible();
}

test('Open on host in the link menu shows the Host browser tool on that address and says when the page does not load',async({page},testInfo)=>{
  await openApp(page);
  await openMenu(page,testInfo);
  await expect(page.getByRole('menuitem')).toHaveText(['Copy','Open','Open on host']);
  expect(await calls(page,'host_browser_start')).toEqual([]);
  // The relay answers the start with its state and then the failure.
  await page.evaluate(({running,failed})=>window.hostLink.relay.push([1,...running],[1,...failed]),{
    running:relayMessage({type:'state',state:'running',capabilities:{control:true}}),
    failed:relayMessage({type:'loadFailed',reason:'Refused',url}),
  });
  await page.getByRole('menuitem',{name:'Open on host',exact:true}).click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(async()=>(await calls(page,'host_browser_start')).length).toBeGreaterThan(0);
  // Every start is on the address and the tool's session; nothing is started without one.
  for(const start of await calls(page,'host_browser_start'))expect(start).toMatchObject({sessionId:'native-2',url});
  // The tool is shown with the failure and Try again, never a blank view; nothing opened on this device.
  const tool=page.getByRole('alert').filter({hasText:url});
  await expect(tool).toBeVisible();
  await expect(tool.getByRole('button',{name:'Try again',exact:true})).toBeVisible();
  expect(await calls(page,'open_auth_url')).toEqual([]);
});

test('the terminal does not move or lose its place when the link menu opens with the soft keyboard up',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='phone','The soft keyboard is a phone.');
  await openApp(page);
  await onAdapter(page,adapter=>adapter.focus());
  await shrinkVisualViewport(page,320);
  const before=await terminalBounds(page);
  await openMenu(page,testInfo);
  await expect(page.getByRole('menuitem',{name:'Open on host',exact:true})).toBeVisible();
  expect(await terminalBounds(page)).toEqual(before);
  const box=(await menu(page).boundingBox())!;
  expect(box.y+box.height).toBeLessThanOrEqual(page.viewportSize()!.height-320+1);
});
