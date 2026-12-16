import {installNativeBridge} from './fixtures/nativeBridge';
import {workspaceControl,openPreferenceCategory} from './fixtures/workspaceControl';
import {controlContrast} from './fixtures/controlContrast';
import { openGestureSettings, saveAdvancedGesture, expectGestureBinding } from './fixtures/gestureSettings';
import { expect, test, type Page } from '@playwright/test';

const fontFile = new URL('./fixtures/LiberationMono-Regular.ttf', import.meta.url).pathname;

async function preferences(page: import('@playwright/test').Page) {
  await (await workspaceControl(page,'Preferences')).click();
  await openPreferenceCategory(page,'Appearance');
  await page.getByText('Imported fonts', { exact: true }).click();
}

test('local fonts persist, load under the font CSP, reject bad files, and delete cleanly', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.resourceType() === 'font') requests.push(request.url()); });
  await page.goto('/');
  await preferences(page);
  await page.evaluate(() => { const meta = document.createElement('meta'); meta.httpEquiv = 'Content-Security-Policy'; meta.content = "font-src 'self' data:"; document.head.append(meta); });
  await page.getByLabel('Import font file').setInputFiles({name: 'invalid.woff2', mimeType: 'font/woff2', buffer: Buffer.from('wOF2invalid font bytes')});
  await expect(page.getByRole('alert')).toContainText('browser rejected');
  await page.getByLabel('Import font file').setInputFiles(fontFile);
  await expect(page.getByRole('button', {name: 'Delete font LiberationMono-Regular.ttf', exact: true})).toBeVisible();
  const select = page.getByRole('combobox', {name: 'Imported terminal font', exact: true});
  const id = await select.locator('option').nth(1).getAttribute('value');
  await select.selectOption(id!);
  await page.getByRole('combobox', {name: 'Imported CJK fallback', exact: true}).selectOption(id!);
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).some(font => font.family.startsWith('lazysh-font-') && font.status === 'loaded'))).toBe(true);
  await page.reload();
  await preferences(page);
  await expect(page.getByRole('combobox', {name: 'Imported terminal font', exact: true})).toHaveValue(id!);
  await expect(page.getByRole('combobox', {name: 'Imported CJK fallback', exact: true})).toHaveValue(id!);
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter(font => font.family.startsWith('lazysh-font-') && font.status === 'loaded').length)).toBe(2);
  expect(requests).toEqual([]);
  await page.getByRole('button', {name: 'Delete font LiberationMono-Regular.ttf', exact: true}).click();
  await expect(page.getByRole('combobox', {name: 'Imported terminal font', exact: true})).toHaveValue('');
  await expect(page.getByRole('combobox', {name: 'Imported CJK fallback', exact: true})).toHaveValue('');
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter(font => font.family.startsWith('lazysh-font-')).length)).toBe(0);
});

test('font count is bounded and missing selections report fallback explicitly', async ({ page }) => {
  await page.goto('/');
  await preferences(page);
  for (let count = 1; count <= 4; count++) {
    await page.getByLabel('Import font file').setInputFiles(fontFile);
    await expect(page.getByRole('button', {name: 'Delete font LiberationMono-Regular.ttf', exact: true})).toHaveCount(count);
  }
  await page.getByLabel('Import font file').setInputFiles(fontFile);
  await expect(page.getByRole('alert')).toContainText('at most 4');
  await page.evaluate(() => localStorage.setItem('lazysh.device-fonts.v1', JSON.stringify({primary: '00000000-0000-0000-0000-000000000000'})));
  await page.reload();
  await preferences(page);
  await expect(page.getByRole('status').filter({hasText: 'font is missing on this device'})).toBeVisible();
  await page.getByRole('button', {name: 'Delete all imported fonts'}).click();
  await expect(page.getByRole('button', {name: 'Delete font LiberationMono-Regular.ttf', exact: true})).toHaveCount(0);
});

test('brand, light and dark themes keep controls readable and reset', async ({ page }, testInfo) => {
  await page.goto('/');
  await (await workspaceControl(page,'Preferences')).click();
  await openPreferenceCategory(page,'Appearance');
  const appTheme = page.getByRole('button', {name: /^App theme:/});
  await expect(appTheme).toHaveText('App theme: lazysh');
  await expect(page.getByRole('combobox', {name: 'Terminal theme', exact: true})).toHaveValue('forest');
  for (const theme of ['forest', 'paper', 'midnight']) {
    await appTheme.click();
    const sheet = page.getByRole('dialog', {name: 'App theme'});
    await expect(page.locator('[data-settings-page=appearance]')).toBeVisible();
    await sheet.getByRole('radio', {name: theme === 'forest' ? 'lazysh' : theme}).check();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', theme);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(appTheme).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', theme);
    await page.locator('[data-settings-page=appearance]').evaluate(async page => {
      await Promise.all(page.getAnimations().map(animation => animation.finished));
    });
    const contrast = await page.getByRole('dialog').evaluate(controlContrast);
    const failed = contrast.findIndex(item => item.ratio < 4.5);
    if (failed !== -1) {
      const styles = await page.getByRole('dialog').evaluate((dialog, index) => {
        let node: Element | null = Array.from(dialog.querySelectorAll('h2, p, label, input:not([type=checkbox]), select, button'))
          .filter(child => child.checkVisibility() && getComputedStyle(child).opacity === '1')[index];
        const chain = [];
        const context = document.createElement('canvas').getContext('2d')!;
        while (node && chain.length < 32) {
          const style = getComputedStyle(node);
          context.fillStyle = style.color;
          const canvasColor = context.fillStyle;
          context.fillStyle = style.backgroundColor;
          chain.push({tag: node.tagName, opacity: style.opacity, color: style.color, background: style.backgroundColor, canvasColor, canvasBackground: context.fillStyle});
          node = node.parentElement;
        }
        return chain;
      }, failed);
      console.log('Contrast failure style chain', JSON.stringify({theme, styles}));
    }
    expect(contrast.filter(item => item.ratio < 4.5), theme).toEqual([]);
    await page.screenshot({path: testInfo.outputPath(`${theme}-preferences.png`)});
  }
  await openPreferenceCategory(page,'Reset');
  await page.getByRole('button', {name: 'Reset preferences', exact: true}).click();
  await openPreferenceCategory(page,'Appearance');
  await expect(appTheme).toHaveText('App theme: lazysh');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'forest');
});

test('gesture bindings and advanced chords survive reload and gesture reset preserves the shortcut library', async ({ page }) => {
  await page.goto('/');
  await openGestureSettings(page);
  await saveAdvancedGesture(page, 'Double tap', 'C-b, S-t');
  await page.getByRole('combobox', {name: 'Swipe left', exact: true}).selectOption('nextSession');
  await page.getByRole('combobox', {name: 'D-pad left corner', exact: true}).selectOption('custom');
  await page.getByLabel('D-pad left corner chord', {exact: true}).fill('text:/clear');
  await page.getByRole('button', {name: 'Save D-pad left corner chord', exact: true}).click();
  await openPreferenceCategory(page,'Input');
  await page.getByText('Keyboard chords', {exact: true}).click();
  await page.getByLabel('Chord name', {exact: true}).fill('Agent pane');
  await page.getByLabel('Key sequence', {exact: true}).fill('F12, M-h');
  await page.getByRole('button', {name: 'Add chord', exact: true}).click();
  await page.reload();
  await openGestureSettings(page);
  await expectGestureBinding(page, 'Double tap', 'C-b, S-t');
  await expect(page.getByRole('combobox', {name: 'Swipe left', exact: true})).toHaveValue('nextSession');
  await expect(page.getByLabel('D-pad left corner chord', {exact: true})).toHaveValue('text:/clear');
  await page.getByRole('button', {name: 'Reset gestures', exact: true}).click();
  await expect(page.getByRole('combobox', {name: 'Double tap', exact: true})).toHaveValue('none');
  await expect(page.getByLabel('Double tap chord', {exact: true})).toHaveCount(0);
  await openPreferenceCategory(page,'Input');
  await page.getByText('Keyboard chords', {exact: true}).click();
  await expect(page.getByText('Agent pane: F12, M-h', {exact: true})).toBeVisible();
});

test('explicit Zellij tab and pane gesture actions persist and reset to their defaults', async ({page}) => {
  await page.goto('/');
  await openGestureSettings(page);
  const bindings=[['Swipe left','nextZellijTab','none'],['Swipe right','previousZellijTab','none'],['Two-finger swipe left','nextZellijPane','auto'],['Two-finger swipe right','previousZellijPane','auto']];
  for(const [label,action,initial] of bindings){
    const select=page.getByRole('combobox',{name:label,exact:true});
    await expect(select).toHaveValue(initial);
    await select.selectOption(action);
  }
  await page.reload();
  await openGestureSettings(page);
  for(const [label,action] of bindings) await expect(page.getByRole('combobox',{name:label,exact:true})).toHaveValue(action);
  await expect(page.getByRole('combobox',{name:'Two-finger swipe up',exact:true})).toHaveValue('auto');
  await page.getByRole('button',{name:'Reset gestures',exact:true}).click();
  for(const [label,,initial] of bindings) await expect(page.getByRole('combobox',{name:label,exact:true})).toHaveValue(initial);
});


test('long settings use a mobile page with a persistent close action and short choices stay sheets',async({page},testInfo)=>{
  await page.goto('/'); await preferences(page);
  const dialog=page.getByRole('dialog',{name:'Preferences',exact:true});
  const close=dialog.getByRole('button',{name:'Close Preferences',exact:true});
  const phone=testInfo.project.name==='phone';
  if(phone){
    for(const height of [844,420]){
      await page.setViewportSize({width:393,height});
      const bounds=(await dialog.boundingBox())!;
      expect(bounds.x).toBe(0);expect(bounds.y).toBe(0);expect(bounds.width).toBe(393);expect(bounds.height).toBe(height);
      await dialog.locator('.dialog-content').evaluate(element=>{element.scrollTop=element.scrollHeight;});
      await expect(close).toBeInViewport();
      expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
    }
    await page.setViewportSize({width:393,height:844});
  }else{
    const bounds=(await dialog.boundingBox())!; expect(bounds.width).toBe(920);expect(bounds.x).toBeGreaterThan(0);expect(bounds.y).toBeGreaterThan(0);
  }
  await page.screenshot({path:testInfo.outputPath('settings-presentation.png')});
  await close.click(); await page.keyboard.press('Control+k');
  const choices=page.getByRole('dialog',{name:'Command palette',exact:true});
  await expect(choices).toBeVisible();
  expect(await choices.locator('..').getAttribute('data-mobile-presentation')).toBe('sheet');
  if(phone){const bounds=(await choices.boundingBox())!;expect(bounds.y).toBeGreaterThan(0);expect(bounds.y+bounds.height).toBeLessThan(844);}
  await page.screenshot({path:testInfo.outputPath('choice-sheet.png')});
  await page.keyboard.press('Escape');await expect(choices).toHaveCount(0);
});


test('Preferences starts with compact categories at the top and keeps drafts while switching them',async({page},testInfo)=>{
  await page.goto('/');if(testInfo.project.name==='phone')await page.setViewportSize({width:393,height:852});
  await (await workspaceControl(page,'Preferences')).click();
  const dialog=page.getByRole('dialog',{name:'Preferences',exact:true});
  await expect(dialog.getByRole('button',{name:'Close Preferences',exact:true})).toBeFocused();
  expect(await dialog.locator('.dialog-content').evaluate(node=>node.scrollTop)).toBe(0);
  expect(await dialog.locator('[data-settings-page]:visible').count()).toBe(0);
  await expect(dialog.getByRole('spinbutton',{name:'Font size',exact:true})).toBeHidden();
  await expect(dialog.getByRole('searchbox',{name:'Search settings',exact:true})).toBeInViewport({ratio:0.9});
  await expect(dialog.locator('.settings-index button').first()).toBeInViewport({ratio:0.9});
  await page.screenshot({path:testInfo.outputPath('preferences-category-entry.png'),animations:'disabled'});
  await openPreferenceCategory(page,'Input');await page.getByRole('button',{name:'Text snippets',exact:true}).click();
  const name=dialog.getByRole('textbox',{name:'Snippet name',exact:true}),text=dialog.getByRole('textbox',{name:'Snippet text',exact:true});
  await name.fill('Unsent');await text.fill(' exact local draft ');const original=await text.elementHandle();
  await dialog.getByRole('button',{name:'Back',exact:true}).click();
  await dialog.getByRole('button',{name:'Back',exact:true}).click();
  await openPreferenceCategory(page,'Appearance');await expect(dialog.getByRole('spinbutton',{name:'Font size',exact:true})).toBeVisible();
  await openPreferenceCategory(page,'Input');await dialog.getByRole('button',{name:'Text snippets',exact:true}).click();await expect(name).toHaveValue('Unsent');await expect(text).toHaveValue(' exact local draft ');
  expect(await original!.evaluate(node=>node.isConnected)).toBe(true);
  expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  const handled=await page.evaluate(()=>{const back=new Event('lazysh-workspace-back',{cancelable:true});window.dispatchEvent(back);return back.defaultPrevented;});
  expect(handled).toBe(true);
  await expect(dialog.getByRole('button',{name:'Text snippets',exact:true})).toBeFocused();
  await dialog.getByRole('button',{name:'Close Preferences',exact:true}).focus();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button',{name:'Keyboard and gestures',exact:true})).toBeFocused();
  await openPreferenceCategory(page,'Appearance');
  if(testInfo.project.name==='desktop'){
    const search=dialog.locator('.settings-index').getByRole('searchbox',{name:'Search settings',exact:true});
    await expect(search).toBeVisible();await search.focus();await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button',{name:'Close Preferences',exact:true})).toBeFocused();
  }
  await page.emulateMedia({reducedMotion:'reduce',forcedColors:'active'});
  await expect(dialog.locator('[data-settings-page="appearance"]')).toHaveCSS('animation-name','none');
  await expect(dialog.locator('.settings-detail-header')).toHaveCSS('backdrop-filter','none');
  for(const width of [320,600,768,1280]){
    await page.setViewportSize({width,height:852});
    await dialog.locator('.settings-navigation').evaluate(node=>{(node as HTMLElement).style.fontSize='20px';});
    expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
    await expect(dialog.getByRole('button',{name:'Close Preferences',exact:true})).toBeInViewport();
  }
  await page.keyboard.press('Escape');await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
});

test('control contrast composites translucent text and ancestor groups on solid reading surfaces',async({page})=>{
  await page.setContent(`<main style="background:black;color:white">
    <p>Opaque positive</p>
    <p style="color:rgb(255 255 255 / 10%)">Transparent foreground</p>
    <div style="opacity:.1"><p>Transparent group</p></div>
    <div style="opacity:.5;background:white"><div style="background:rgb(0 0 0 / 50%)"><p style="color:black">Nested layers</p></div></div>
    <p style="opacity:.5">Excluded leaf</p>
  </main>`);
  const samples=await page.locator('main').evaluate(controlContrast);
  expect(samples.map(sample=>sample.text)).not.toContain('Excluded leaf');
  expect(samples.find(sample=>sample.text==='Opaque positive')!.ratio).toBe(21);
  for(const text of ['Transparent foreground','Transparent group'])expect.soft(samples.find(sample=>sample.text===text)!.ratio,text).toBeLessThan(1.3);
  // Black text stays black over the outer black; the white panel is first
  // dimmed by its 50%-black child, then the whole group is composited at 50%.
  const layered=samples.find(sample=>sample.text==='Nested layers')!.ratio;
  expect.soft(layered).toBeGreaterThan(1.9);expect.soft(layered).toBeLessThan(2.1);
});

async function androidPreferenceProfile(page: Page, legacy: {appTheme?: string; theme?: string; fontSize?: number}) {
  await installNativeBridge(page);
  await page.addInitScript(initial => {
    window.nativeFixtureInvoke = async command => command === 'list_hosts' ? [] : undefined;
    Object.defineProperty(navigator, 'userAgent', {value: navigator.userAgent + ' Android'});
    // Simulate the older LocalStorage copy returned after a process stop.
    localStorage.setItem('lazysh.preferences.v1', JSON.stringify({version: 1, ...initial}));
  }, legacy);
}

test('Android reset restores the committed theme when the WebView reloads an older local copy', async ({page}) => {
  await androidPreferenceProfile(page, {appTheme: 'paper', theme: 'paper'});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'paper');
  await (await workspaceControl(page, 'Preferences')).click();
  await openPreferenceCategory(page, 'Reset');
  await page.getByRole('button', {name: 'Reset preferences'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'forest');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'forest');
});

test('Android preserves changes from consecutive preference writes', async ({page}) => {
  await androidPreferenceProfile(page, {fontSize: 22});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'forest');
  await page.evaluate(async () => {
    const {savePreferences} = await import('/src/preferences.ts');
    await Promise.all([
      savePreferences(previous => ({...previous, appTheme: 'paper'})),
      savePreferences(previous => ({...previous, fontFamily: 'monospace'})),
    ]);
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'paper');
  expect(await page.evaluate(async () => (await import('/src/preferences.ts')).getPreferences())).toMatchObject({
    appTheme: 'paper', fontSize: 22, fontFamily: 'monospace',
  });
});
