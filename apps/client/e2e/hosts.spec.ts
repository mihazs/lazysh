import {workspaceControl,openPreferenceCategory} from './fixtures/workspaceControl';
import { installNativeBridge } from './fixtures/nativeBridge';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  await installNativeBridge(page);
  await page.addInitScript(() => {
    let hosts = [{id:'fixture-host', name:'Touch workstation', hostname:'fixture.invalid', username:'test', port:22}];
    window.nativeFixtureInvoke = async(command: string, args: Record<string, unknown> = {}) => {
        if (command === 'list_hosts') return hosts;
        if (command === 'local_capability') return {available:false, reason:'Test fixture'};
        if (command === 'delete_host') { hosts=[]; return; }
        if (command === 'save_host') { const next=args.host as typeof hosts[number]; hosts=hosts.map(host=>host.id===next.id?next:host); return next; }
        if (command.startsWith('plugin:event|')) return 1;
        throw new Error(`Unexpected native command: ${command}`);
    };
  });
});

test('first-run checklist fits the viewport and opens the existing host editor',async({page},testInfo)=>{
  if(testInfo.project.name==='phone')await page.setViewportSize({width:320,height:640});
  await page.addInitScript(()=>{
    const previous=window.nativeFixtureInvoke;
    window.nativeFixtureInvoke=(command,args)=>command==='list_hosts' ? Promise.resolve([]) : previous(command,args);
  });
  await page.goto('/');
  const checklist=page.getByRole('region',{name:'Get started'});
  await expect(checklist).toBeVisible();
  const bounds=await checklist.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await checklist.getByRole('button',{name:'Add a host'}).click();
  await expect(page.getByRole('dialog',{name:'Add a host'})).toBeVisible();
});

test('home and sidebar display the canonical Bed Mode mark',async({page},testInfo)=>{
  await page.goto('/');
  const welcomeMark=page.getByRole('img',{name:'lazysh',exact:true});
  let welcomeSource:string|null=null;
  if(testInfo.project.name==='phone')await expect(welcomeMark).toHaveCount(0);
  else {
    await expect(welcomeMark).toBeVisible();
    await expect.poll(()=>welcomeMark.evaluate(image=>(image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth)).toBe(256);
    const bounds=await welcomeMark.boundingBox();
    expect(bounds!.width).toBeGreaterThan(64);expect(bounds!.height).toBe(bounds!.width);
    expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    welcomeSource=await welcomeMark.getAttribute('src');
    await page.screenshot({path:testInfo.outputPath('welcome-brand.png')});
  }
  if(testInfo.project.name==='phone')await page.getByRole('button',{name:'Open hosts',exact:true}).tap();
  const brand=page.getByRole('complementary',{name:'Hosts and connections'}).locator('.brand');
  const mark=brand.locator('img.brand-mark');
  await expect(brand).toBeVisible();
  await expect(mark).toBeVisible();
  if(welcomeSource)expect(await mark.getAttribute('src')).toBe(welcomeSource);
  await expect(mark).toHaveAttribute('alt','');
  await expect(mark).toHaveAttribute('aria-hidden','true');
  await expect(brand.getByRole('img',{name:/lazysh|Bed Mode/})).toHaveCount(0);
  expect((await brand.innerText()).match(/lazysh/g)).toHaveLength(1);
  expect(await brand.innerText()).not.toContain('l_');
  await expect.poll(()=>mark.evaluate(image=>(image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth)).toBe(256);
  const canonical=await readFile(new URL('../../../brand/lazysh/svg/icon-gradient.svg',import.meta.url),'utf8');
  const svg=await mark.evaluate(async(image,original)=>{
    const normalize=(text:string)=>new DOMParser().parseFromString(text,'image/svg+xml').documentElement.outerHTML;
    return [normalize(await(await fetch((image as HTMLImageElement).src)).text()),normalize(original)];
  },canonical);
  expect(svg[0]).toBe(svg[1]);
  // Match existing host geometry checks: wait for the drawer to settle.
  await mark.scrollIntoViewIfNeeded();
  const dimensions=await mark.boundingBox();
  expect(dimensions?.width).toBe(35);expect(dimensions?.height).toBe(35);
  expect(dimensions!.x).toBeGreaterThanOrEqual(0);
  expect(dimensions!.x+dimensions!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(page.getByRole('button',{name:'Connect to Touch workstation',exact:true})).toBeVisible();
  await brand.screenshot({path:testInfo.outputPath('sidebar-brand.png')});
});

test('host actions remain reachable by touch and keyboard without connecting', async ({ page }, testInfo) => {
  await page.goto('/');
  const phone = testInfo.project.name === 'phone';
  if (phone) await page.getByRole('button', {name:'Open hosts', exact:true}).tap();
  const connect = page.getByRole('button', {name:'Connect to Touch workstation', exact:true});
  await expect(connect).toBeVisible();
  if (!phone) await connect.focus();
  const edit = page.getByRole('button', {name:'Edit Touch workstation', exact:true});
  const remove = page.getByRole('button', {name:'Delete Touch workstation', exact:true});
  await expect(edit).toBeVisible();
  await expect(remove).toBeVisible();
  if (phone) {
    for (const button of [edit, remove]) {
      // Wait for the drawer transition to settle before measuring its targets.
      await button.scrollIntoViewIfNeeded();
      const bounds = await button.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    }
    await remove.tap();
  } else {
    await page.keyboard.press('Tab');
    await expect(edit).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
  }
  const dialog = page.getByRole('dialog', {name:'Delete host', exact:true});
  await expect(dialog).toBeVisible();
  await expect(connect).toHaveCount(1);
  await dialog.getByRole('button', {name:'Delete host', exact:true}).click();
  await expect(connect).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('host transport detail preserves edits and reveals invalid hidden fields', async ({page}) => {
  await page.goto('/');
  if (test.info().project.name === 'phone') await page.getByRole('button', {name:'Open hosts', exact:true}).click();
  else await page.getByRole('button', {name:'Connect to Touch workstation', exact:true}).focus();
  await page.getByRole('button', {name:'Edit Touch workstation', exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Edit host',exact:true});
  const reopen=async()=>{
    if (test.info().project.name !== 'phone') await page.getByRole('button',{name:'Connect to Touch workstation',exact:true}).focus();
    await page.getByRole('button',{name:'Edit Touch workstation',exact:true}).click();
    await page.getByTestId('host-transport-open').click();
    await expect(page.getByTestId('host-transport')).toHaveValue('mosh');
  };
  await expect(editor.getByLabel('Preferred transport',{exact:true})).not.toBeVisible();
  await editor.getByTestId('host-transport-open').click();
  const detail=page.getByRole('dialog',{name:'Transport',exact:true});
  await detail.getByTestId('host-transport').selectOption('mosh');
  const server=detail.getByLabel('Mosh server path',{exact:true});
  await server.press('Enter');
  await expect(detail).toBeVisible();
  await server.fill('');
  await page.keyboard.press('Escape');
  await expect(editor).toBeVisible();
  await editor.getByRole('button',{name:'Save host',exact:true}).click();
  await expect(detail).toBeVisible();
  await expect(detail.getByRole('alert')).toBeVisible();
  await expect(server).toBeFocused();
  await server.fill('/opt/mosh-server');
  await detail.getByTestId('host-transport-back').click();
  await editor.getByTestId('host-transport-open').click();
  await expect(page.getByLabel('Mosh server path',{exact:true})).toHaveValue('/opt/mosh-server');
  await page.getByTestId('host-transport-back').click();
  await editor.getByRole('button',{name:'Save host',exact:true}).click();
  await reopen();
  await expect(page.getByLabel('Mosh server path',{exact:true})).toHaveValue('/opt/mosh-server');
  await page.getByTestId('host-transport').selectOption('ssh');
  await page.getByTestId('host-transport-back').click();
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  await reopen();
  await page.getByTestId('host-transport-back').click();
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:'Add host',exact:true}).click();
  await page.getByTestId('host-transport-open').click();
  await expect(page.getByTestId('host-transport')).toHaveValue('auto');
});

test('phone host form stays legible and fits the viewport while focusing fields', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'Phone form layout');
  await page.goto('/');
  await page.getByRole('button', {name:'Open hosts', exact:true}).tap();
  await page.getByRole('button', {name:'Edit Touch workstation', exact:true}).tap();
  const dialog = page.getByRole('dialog', {name:'Edit host', exact:true});
  await dialog.getByTestId('host-transport-open').click();
  await page.getByRole('combobox', {name:'Preferred transport', exact:true}).selectOption('auto');
  await page.getByTestId('host-transport-back').click();
  for (const width of [360, 384, 393, 412]) {
    await page.setViewportSize({width, height: 844});
    for (const placeholder of ['Home workstation', 'workstation.local', 'Your SSH username']) {
      const field = dialog.getByPlaceholder(placeholder, {exact:true});
      await field.tap();
      expect(await field.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
      const bounds = await field.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await dialog.getByRole('button', {name:'Save host', exact:true}).tap({trial:true});
  }
});

test('preferences expose host multiplexer editing and keep mobile checkbox text beside controls', async ({page},testInfo) => {
  await page.goto('/');
  await (await workspaceControl(page,'Preferences')).click();
  const settings=page.getByRole('dialog',{name:'Preferences',exact:true});
  await openPreferenceCategory(page,'Security');
  const lock=settings.getByRole('region',{name:'App lock settings',exact:true});
  await lock.scrollIntoViewIfNeeded();
  const gutter=await lock.evaluate(element=>{
    const dialog=element.closest('[role="dialog"]')!.getBoundingClientRect();
    const bounds=element.getBoundingClientRect();
    return {left:bounds.left-dialog.left,right:dialog.right-bounds.right};
  });
  expect(gutter.left).toBeGreaterThanOrEqual(16);
  expect(gutter.right).toBeGreaterThanOrEqual(16);
  await settings.screenshot({path:testInfo.outputPath('settings-gutters.png')});
  await openPreferenceCategory(page,'Connections');
  await settings.getByRole('region',{name:'Default multiplexer',exact:true}).getByRole('button',{name:'Edit Touch workstation',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Edit host',exact:true});
  await editor.getByRole('combobox',{name:'Default multiplexer',exact:true}).selectOption('herdr');
  await editor.getByRole('textbox',{name:'Default multiplexer session',exact:true}).fill('mobile');
  const checkbox=editor.getByRole('checkbox').last();
  await checkbox.scrollIntoViewIfNeeded();
  const row=await checkbox.evaluate(input=>{
    const label=input.closest('label')!;
    const text=document.createRange();text.selectNodeContents(label);text.setStartAfter(input);
    const control=input.getBoundingClientRect(), words=text.getBoundingClientRect();
    return {controlRight:control.right,textLeft:words.left,controlTop:control.top,textBottom:words.bottom,scrolls:label.scrollWidth>label.clientWidth};
  });
  expect(row.textLeft).toBeGreaterThan(row.controlRight);
  expect(row.textBottom).toBeGreaterThan(row.controlTop);
  expect(row.scrolls).toBe(false);
  await editor.screenshot({path:testInfo.outputPath('checkbox-alignment.png')});
  expect(await editor.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
});

test('workspace restore details disclose without connecting and leave Dismiss reachable',async({page},testInfo)=>{
  await page.addInitScript(()=>localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'fixture-host'}])));
  await page.goto('/');
  const restore=page.getByRole('button',{name:'Restore previous workspace',exact:true});
  const dismiss=page.getByRole('button',{name:'Dismiss',exact:true});
  await expect(restore).toBeVisible();
  await page.evaluate(()=>{
    const invoke=window.nativeFixtureInvoke;
    Object.assign(window,{restoreCommands:[] as string[]});
    window.nativeFixtureInvoke=async(command,args,options)=>{
      (window as Window & {restoreCommands:string[]}).restoreCommands.push(command);
      return invoke(command,args,options);
    };
  });
  const banner=page.locator('.workspace > .workspace-restore');
  const details=banner.getByRole('button',{name:'Workspace details',exact:true});
  await expect(details).toHaveAttribute('aria-expanded','false');
  await expect(banner.locator('.workspace-restore-help')).toHaveCount(0);
  expect(await banner.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded','true');
  await expect(banner.getByText('Uses saved credentials; tmux, Herdr and Zellij reattach to their sessions.',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as Window & {restoreCommands:string[]}).restoreCommands)).toEqual([]);
  await expect(dismiss).toBeInViewport();
  await banner.screenshot({path:testInfo.outputPath('workspace-restore.png')});
  await dismiss.click();
  await expect(restore).toHaveCount(0);
});
