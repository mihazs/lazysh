import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';
import type {mountHostSetup} from './fixtures/HostSetupHarness';
declare global {interface Window {hostSetup:ReturnType<typeof mountHostSetup>;}}

/** A fresh connection to the same host; the stored answer stays in localStorage, the fake host keeps what was installed. */
async function mount(page:import('@playwright/test').Page) {
  await page.evaluate(async()=>{
    window.hostSetup?.dispose();
    const {mountHostSetup}=await import('/e2e/fixtures/HostSetupHarness.tsx');
    window.hostSetup=mountHostSetup({key:'owned-host',label:'Build box'});
  });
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
  await expect.poll(()=>page.evaluate(()=>window.hostSetup.calls.length)).toBe(1);
  await expect(root.locator('.host-setup')).toHaveCount(0);
  expect(await written(page)).toBe(0);
});
