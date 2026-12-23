import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';

declare global {interface Window {homeCalls:string[];releaseHomeHosts:()=>void;finishConnect:(failure?:string)=>void}}

async function openHome(page:Page,hasHost:boolean,delayed=false) {
  await installNativeBridge(page);
  await page.addInitScript(({hasHost,delayed})=>{
    window.homeCalls=[];
    let release:()=>void=()=>{};
    const gate=new Promise<void>(resolve=>{release=resolve;});window.releaseHomeHosts=release;
    let hosts=hasHost?[{id:'home-host',name:'A very long saved workstation name that must fit on a narrow phone',hostname:'fixture.invalid',username:'owner',port:2222,transport:'mosh'}]:[];
    window.nativeFixtureInvoke=async (command,args)=>{
      window.homeCalls.push(command);
      if(command==='list_hosts'){
        if(delayed)await gate;
        return hosts;
      }
      if(command==='save_host'){hosts=[args.host as typeof hosts[number]];return args.host;}
      if(command==='has_credentials')return false;
      if(command==='local_capability')return {available:false,reason:'Synthetic'};
      if(command==='transport_capabilities')return {mosh:true,et:false};
      if(command.startsWith('plugin:'))return;
      throw new Error(`Unexpected home command: ${command}`);
    };
  },{hasHost,delayed});
  await page.goto('/');
}

test('phone home keeps an unfinished checklist after a host is saved',async({page},info)=>{
  test.skip(info.project.name!=='phone');
  await page.setViewportSize({width:320,height:640});
  await page.addInitScript(()=>localStorage.setItem('lazysh:first-run','active'));
  await openHome(page,true);
  const checklist=page.getByRole('region',{name:'Get started'});
  await expect(checklist).toBeVisible();
  await expect(checklist.getByRole('button',{name:'Connect to a host'})).toBeEnabled();
  const bounds=(await checklist.boundingBox())!;
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(320);
  await checklist.getByRole('button',{name:'Connect to a host'}).click();
  await expect(page.getByRole('dialog',{name:'Command palette'})).toBeVisible();
  expect(await page.evaluate(()=>window.homeCalls.filter(call=>call==='connect'))).toEqual([]);
});

test('saving the first host carries the checklist into phone home',async({page},info)=>{
  test.skip(info.project.name!=='phone');
  await page.setViewportSize({width:320,height:640});
  await openHome(page,false);
  await page.getByRole('region',{name:'Get started'}).getByRole('button',{name:'Add a host'}).click();
  const editor=page.getByRole('dialog',{name:'Add a host'});
  await editor.getByLabel('Name',{exact:true}).fill('Owned host');
  await editor.getByLabel('Hostname or IP').fill('fixture.invalid');
  await editor.getByLabel('Username').fill('owner');
  await editor.getByRole('button',{name:'Save host'}).click();
  await expect(page.getByRole('region',{name:'Saved connections'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Get started'}).getByRole('button',{name:'Connect to a host'})).toBeVisible();
  expect(await page.evaluate(()=>window.homeCalls.filter(call=>call==='connect'))).toEqual([]);
});

test('phone home shows loading, then a saved host and explicit connection and add actions',async({page},info)=>{
  test.skip(info.project.name!=='phone','Phone home');
  await page.setViewportSize({width:320,height:844});
  await openHome(page,true,true);
  const home=page.getByRole('region',{name:'Saved connections'});
  await expect(home.getByRole('status')).toHaveText('Loading hosts…');
  await expect(page.getByText('Good work doesn’t')).toHaveCount(0);
  await page.evaluate(()=>window.releaseHomeHosts());
  const host=home.getByRole('button',{name:'Open saved connection A very long saved workstation name that must fit on a narrow phone'});
  await expect(host).toBeVisible();await expect(host).toHaveAccessibleDescription('Mosh');
  expect(await home.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  const bounds=(await host.boundingBox())!;expect(bounds.height).toBeGreaterThanOrEqual(44);expect(bounds.x+bounds.width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(()=>window.homeCalls.filter(call=>call==='connect'))).toEqual([]);
  await host.click();
  const connection=page.getByRole('dialog',{name:'Connect to A very long saved workstation name that must fit on a narrow phone'});
  await expect(connection).toBeVisible();
  expect(await page.evaluate(()=>window.homeCalls.filter(call=>call==='connect'))).toEqual([]);
  await connection.getByRole('button',{name:/^Close /}).click();
  await expect(host).toBeFocused();
  await home.getByRole('button',{name:'Add host',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Add a host',exact:true});await expect(editor).toBeVisible();
  await editor.getByRole('button',{name:'Close Add a host'}).click();
  for(const [locale,title] of [['pt-BR','Conexões salvas'],['es','Conexiones guardadas']] as const){
    await page.evaluate(async locale=>{const {uiI18n}=await import('/src/i18n/core.ts');await uiI18n.changeLanguage(locale);},locale);
    const translated=page.getByRole('region',{name:title,exact:true});await expect(translated).toBeVisible();
    expect(await translated.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  }
});

test('empty home keeps the first-run welcome, and desktop keeps it with saved hosts',async({page},info)=>{
  await openHome(page,info.project.name!=='phone');
  await expect(page.getByRole('img',{name:'lazysh',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Saved connections'})).toHaveCount(0);
});

test('browser preview keeps the native-only first-run action disabled',async({page})=>{
  await page.goto('/');
  await expect(page.getByRole('button',{name:'Add your first host'})).toBeDisabled();
});

test('phone home lists the connected session above saved connections and resumes it',async({page},info)=>{
  test.skip(info.project.name!=='phone');
  await installNativeBridge(page);
  await page.addInitScript(()=>{
    const host={id:'home-host',name:'Home fixture',hostname:'fixture.invalid',username:'owner',port:22};
    window.nativeFixtureInvoke=async command=>{
      if(command==='list_hosts')return [host];
      if(command==='has_credentials')return false;
      if(command==='connect')return {sessionId:'home-ssh'};
      if(command==='local_capability')return {available:false,reason:'Synthetic'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='multiplexer_tree')return {tmuxAvailable:false,herdrAvailable:false,zellijAvailable:false,tools:[],sessions:[]};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      if(command==='apple_status_capability')return {available:false,reason:'Browser fixture.'};
      if(['cancel_credential_auth','resize','ack_output','disconnect','write'].includes(command) || command.startsWith('plugin:'))return;
      throw new Error(`Unexpected home command: ${command}`);
    };
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Open saved connection Home fixture'}).click();
  const dialog=page.getByRole('dialog',{name:'Connect to Home fixture'});
  await dialog.getByLabel('Password',{exact:true}).fill('synthetic-entry');
  await dialog.getByRole('button',{name:'Connect',exact:true}).click();
  await expect(page.locator('.terminal-canvas:visible')).toBeVisible();
  await page.getByRole('button',{name:'Switch terminal session',exact:true}).click();
  await page.getByRole('dialog',{name:'Switch terminal session'}).getByRole('button',{name:'Home',exact:true}).click();
  const active=page.getByRole('region',{name:'Active sessions'});
  await expect(active).toBeVisible();
  const saved=page.getByRole('heading',{name:'Saved connections'});
  expect((await active.boundingBox())!.y).toBeLessThan((await saved.boundingBox())!.y);
  const card=active.getByRole('button',{name:/^Open active session/});
  await expect(card).toContainText('SSH');await expect(card).toContainText('fixture.invalid');
  await card.click();
  await expect(page.locator('.terminal-canvas:visible')).toBeVisible();
  await expect(active).toHaveCount(0);
});

async function openSavedCredentialHome(page:Page) {
  await installNativeBridge(page);
  await page.addInitScript(()=>{
    const host={id:'row-host',name:'Row fixture',hostname:'fixture.invalid',username:'owner',port:22};
    window.homeCalls=[];
    window.nativeFixtureInvoke=async (command,args)=>{
      window.homeCalls.push(command==='write_stdin'?`write:${String(args.data)}`:command);
      if(command==='list_hosts')return [host];
      if(command==='has_credentials')return true;
      if(command==='connect')return new Promise((resolve,reject)=>{window.finishConnect=failure=>{
        if(failure){reject({kind:'connection',message:failure});return;}
        (args.events as {onmessage:(event:unknown)=>void}).onmessage({type:'data',data:[...new TextEncoder().encode('owner@fixture:~$ make\r\nbuild finished\r\n')]});
        resolve({sessionId:'row-ssh'});
      };});
      if(command==='local_capability')return {available:false,reason:'Synthetic'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='multiplexer_tree')return {tmuxAvailable:true,herdrAvailable:false,zellijAvailable:false,tools:[],sessions:[]};
      if(command==='list_multiplexer_sessions')return [{id:'$1',name:'work',windows:3,attached:false,created:1700000000}];
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{agent:'codex',sessionId:'a',state:'done',event:'turn_completed',project:'/srv/project',updatedAt:'2026-01-01T00:00:00Z',summary:'',eventCount:1,paneId:null}]};
      if(command==='apple_status_capability')return {available:false,reason:'Browser fixture.'};
      if(['cancel_credential_auth','resize','ack_output','disconnect','write_stdin'].includes(command) || command.startsWith('plugin:'))return;
      throw new Error(`Unexpected row connect command: ${command}`);
    };
  });
  await page.goto('/');
}

test('a host with saved credentials connects from its row, offers what runs there and keeps a live miniature',async({page},info)=>{
  test.skip(info.project.name!=='phone','Phone home');
  await page.setViewportSize({width:320,height:640});
  await openSavedCredentialHome(page);
  const home=page.getByRole('region',{name:'Saved connections'});
  const add=home.getByRole('button',{name:'Add host',exact:true});
  const bounds=(await add.boundingBox())!;
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  expect(bounds.x+bounds.width/2).toBeGreaterThan(160);
  expect(bounds.y+bounds.height).toBeGreaterThan(560);
  await home.getByRole('button',{name:'Open saved connection Row fixture'}).click();
  await expect(home.getByRole('status')).toHaveText('Connecting…');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>window.homeCalls.includes('connect'))).toBe(true);
  await page.evaluate(()=>window.finishConnect());
  const sheet=page.getByRole('dialog',{name:'Open on this host'});
  await expect(sheet.getByRole('button',{name:/^work/})).toContainText('3 windows');
  expect(await sheet.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await sheet.getByRole('button',{name:'Recent directories'}).click();
  await sheet.getByRole('button',{name:'/srv/project'}).click();
  await expect(sheet).toHaveCount(0);
  expect(await page.evaluate(()=>window.homeCalls.filter(call=>call.startsWith('write:cd')))).toEqual(["write:cd -- '/srv/project'"]);
  await page.getByRole('button',{name:'Switch terminal session',exact:true}).click();
  const switcher=page.getByRole('dialog',{name:'Switch terminal session'});
  await expect(switcher.locator('.session-thumbnail')).toContainText('build finished');
  expect(await switcher.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('a row connect can be cancelled, and a failure opens the full dialog',async({page},info)=>{
  test.skip(info.project.name!=='phone','Phone home');
  await openSavedCredentialHome(page);
  const home=page.getByRole('region',{name:'Saved connections'});
  const row=home.getByRole('button',{name:'Open saved connection Row fixture'});
  await row.click();
  await expect.poll(()=>page.evaluate(()=>window.homeCalls.includes('connect'))).toBe(true);
  await home.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(home.getByRole('status')).toHaveCount(0);
  await page.evaluate(()=>window.finishConnect());
  await expect.poll(()=>page.evaluate(()=>window.homeCalls.includes('disconnect'))).toBe(true);
  await expect(row).toBeVisible();
  await page.evaluate(()=>{window.homeCalls=[];});
  await row.click();
  await expect.poll(()=>page.evaluate(()=>window.homeCalls.includes('connect'))).toBe(true);
  await page.evaluate(()=>window.finishConnect('Connection refused'));
  await expect(page.getByRole('dialog',{name:'Connect to Row fixture'})).toBeVisible();
});
