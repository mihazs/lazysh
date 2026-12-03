import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';

declare global {interface Window {homeCalls:string[];releaseHomeHosts:()=>void}}

async function openHome(page:Page,hasHost:boolean,delayed=false) {
  await installNativeBridge(page);
  await page.addInitScript(({hasHost,delayed})=>{
    window.homeCalls=[];
    let release:()=>void=()=>{};
    const gate=new Promise<void>(resolve=>{release=resolve;});window.releaseHomeHosts=release;
    window.nativeFixtureInvoke=async command=>{
      window.homeCalls.push(command);
      if(command==='list_hosts'){
        if(delayed)await gate;
        return hasHost?[{id:'home-host',name:'A very long saved workstation name that must fit on a narrow phone',hostname:'fixture.invalid',username:'owner',port:2222,transport:'mosh'}]:[];
      }
      if(command==='has_credentials')return false;
      if(command==='local_capability')return {available:false,reason:'Synthetic'};
      if(command==='transport_capabilities')return {mosh:true,et:false};
      if(command.startsWith('plugin:'))return;
      throw new Error(`Unexpected home command: ${command}`);
    };
  },{hasHost,delayed});
  await page.goto('/');
}

test('phone home shows loading, then a saved host and explicit connection and add actions',async({page},info)=>{
  test.skip(info.project.name!=='phone','Phone home');
  await page.setViewportSize({width:320,height:844});
  await openHome(page,true,true);
  const home=page.getByRole('region',{name:'Saved connections'});
  await expect(home.getByRole('status')).toHaveText('Loading hosts…');
  await expect(page.getByText('Good work doesn’t')).toHaveCount(0);
  await page.evaluate(()=>window.releaseHomeHosts());
  const host=home.getByRole('button',{name:'Connect to A very long saved workstation name that must fit on a narrow phone'});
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
