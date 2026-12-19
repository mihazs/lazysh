import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';
import type {mountHostSetup} from './fixtures/HostSetupHarness';
declare global {interface Window {hostSetup:ReturnType<typeof mountHostSetup>;fakeHost?:unknown;}}

/** A fresh connection to the same host; the stored answer stays in localStorage, the fake host keeps what was installed. */
async function mount(page:import('@playwright/test').Page,agents:string[]=[]) {
  await page.evaluate(async a=>{
    window.hostSetup?.dispose();
    const {mountHostSetup}=await import('/e2e/fixtures/HostSetupHarness.tsx');
    window.hostSetup=mountHostSetup({key:'owned-host',label:'Build box',agents:a});
  },agents);
  return page.locator('.host-setup-fixture');
}
const written=(page:import('@playwright/test').Page)=>page.evaluate(()=>window.hostSetup.calls.filter(call=>call.command==='install_companion'||(call.command==='companion_setup'&&(call.args as {request:{action:string}}).request.action==='apply')).length);

test('the first connect lists what will be written, writes nothing before Always, and sets the host up once',async({page},testInfo)=>{
  await openLocalizedApp(page,'en');
  let root=await mount(page);
  await expect(root.getByRole('heading',{name:'Set up lazysh on Build box'})).toBeVisible();
  await expect(root.getByRole('listitem')).toHaveCount(2);
  await expect(root.getByRole('button')).toHaveText(['Always','Not now','Never']);
  expect(await root.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('host-setup-card.png')});
  expect(await written(page)).toBe(0);
  await root.getByRole('button',{name:'Not now'}).click();
  await expect(root.getByRole('heading')).toHaveCount(0);
  root=await mount(page);
  await expect(root.getByRole('heading',{name:'Set up lazysh on Build box'})).toBeVisible();
  await root.getByRole('button',{name:'Always'}).click();
  await expect(root.getByText('Build box is set up. Restart your shell there to use the browser shim.')).toBeVisible();
  expect(await written(page)).toBe(2);
  // The next connection finds the host done and shows nothing.
  root=await mount(page);
  // One read for the card and one for the host-setup group, and no write.
  await expect.poll(()=>page.evaluate(()=>window.hostSetup.calls.length)).toBe(2);
  await expect(root.locator('.host-setup')).toHaveCount(0);
  expect(await written(page)).toBe(0);
});

test('a detected agent is offered its hooks, which are written only on the answer and once',async({page},testInfo)=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(()=>{(window as unknown as {fakeHost?:unknown}).fakeHost={companion:true,shim:false,hooks:[]};localStorage.clear();});
  let root=await mount(page,['claude']);
  await expect(root.getByRole('checkbox',{name:/Claude Code/})).toBeChecked();
  expect(await root.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('host-setup-hooks.png')});
  expect(await page.evaluate(()=>window.hostSetup.calls.some(call=>JSON.stringify(call.args).includes('hooks')))).toBe(false);
  await root.getByRole('button',{name:'Always'}).click();
  await expect(root.getByText('Build box is set up. Restart your shell there to use the browser shim.')).toBeVisible();
  expect(await page.evaluate(()=>window.hostSetup.calls.filter(call=>call.command==='companion_setup').map(call=>call.args))).toContainEqual({sessionId:'owned-session',request:{action:'apply',shim:true,hooks:['claude']}});
  root=await mount(page,['claude']);
  // One read for the card and one for the host-setup group, and no write.
  await expect.poll(()=>page.evaluate(()=>window.hostSetup.calls.length)).toBe(2);
  await expect(root.locator('.host-setup')).toHaveCount(0);
});

test('Remove lazysh from this host asks first, removes only what the record names, and keeps the companion unless asked',async({page},testInfo)=>{
  await openLocalizedApp(page,'en');
  await page.evaluate(()=>{(window as unknown as {fakeHost?:unknown}).fakeHost={companion:true,shim:true,hooks:[]};localStorage.clear();});
  const root=await mount(page);
  await expect(root.getByText('lazysh is set up on Build box.')).toBeVisible();
  const uninstalls=()=>page.evaluate(()=>window.hostSetup.calls.filter(call=>(call.args as {request?:{action:string}}|undefined)?.request?.action==='uninstall').map(call=>(call.args as {request:unknown}).request));
  await root.getByRole('button',{name:'Remove lazysh from this host'}).click();
  expect(await uninstalls()).toEqual([]);
  await expect(root.getByRole('checkbox',{name:'Also delete the companion from Build box'})).not.toBeChecked();
  expect(await root.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('host-setup-remove.png')});
  await root.getByRole('button',{name:'Remove',exact:true}).click();
  await expect(root.getByText('Removed from Build box.')).toBeVisible();
  expect(await uninstalls()).toEqual([{action:'uninstall',purge:false}]);
  expect(await page.evaluate(()=>window.fakeHost)).toEqual({companion:true,shim:false,hooks:[]});
});
