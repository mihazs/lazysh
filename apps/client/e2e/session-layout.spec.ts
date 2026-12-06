import {workspaceControl,openPreferenceCategory,closePreferences} from './fixtures/workspaceControl';
import { installNativeBridge } from './fixtures/nativeBridge';
import { expect, test, type Page } from '@playwright/test';
import {openShortcutPalette} from './fixtures/shortcutPalette';

function expectInViewport(bounds:{x:number;y:number;width:number;height:number},width:number,height:number) {
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y+bounds.height).toBeLessThanOrEqual(height);
}

async function openSessions(page: Page) {
  for (let index = 0; index < 2; index++) {
    if ((page.viewportSize()?.width ?? 1280) <= 600)
      await page.getByRole('button', {name: 'Open hosts', exact: true}).click();
    await page.getByRole('button', {name: 'Open local terminal', exact: true}).click();
    await expect(page.locator('.session-tabs [role="tab"]')).toHaveCount(index + 1);
  }
  await expect(page.locator('.terminal-canvas:visible .xterm-helper-textarea')).toHaveCount(1);
  const trigger = page.getByRole('button', {name: 'Switch terminal session', exact: true});
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  return page.getByRole('dialog', {name: 'Switch terminal session', exact: true});
}

test.beforeEach(async ({page}) => {
  await installNativeBridge(page, {reason:'Synthetic native access fixture.',generation:'1'}, {clipboardAndroid: true});
  await page.addInitScript(() => {
    let connections = 0;
    const sizes: {cols: number; rows: number}[] = [];
    Object.assign(window, {terminalSizes: sizes});
    window.nativeFixtureInvoke = async(command: string, args: Record<string, unknown> = {}) => {
        if (command === 'list_hosts') return [];
        if (command === 'app_icon_status') return {available: false, current: 'unknown', reason: 'Alternate Home Screen icons require iOS; synthetic fixture.'};
        if (command === 'local_capability') return {available: true, reason: 'Synthetic terminal fixture; no shell starts.'};
        if (command === 'local_connect') return {sessionId: `local:fixture-${++connections}`};
        if (command === 'local_resize') { sizes.push(args as {cols: number; rows: number}); return; }
        if (['local_ack', 'local_disconnect'].includes(command)) return;
        if (command.startsWith('plugin:event|')) return 1;
        throw new Error(`Unexpected fixture command: ${command}`);
    };
  });
});

test('list remains default; cards persist across reload and select the exact existing session', async ({page}) => {
  await page.goto('/');
  let dialog = await openSessions(page);
  await expect(dialog.locator('.session-switcher')).toHaveAttribute('data-layout', 'list');
  const choices = dialog.locator('.session-choice');
  await expect(choices).toHaveCount(2);
  const first = await choices.nth(0).boundingBox(), second = await choices.nth(1).boundingBox();
  expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
  await page.keyboard.press('Escape');
  await (await workspaceControl(page,'Preferences')).click();
  await openPreferenceCategory(page,'Appearance');
  await page.getByRole('combobox', {name: 'Session switcher layout', exact: true}).selectOption('cards');
  await page.keyboard.press('Escape');
  await page.reload();
  dialog = await openSessions(page);
  await expect(dialog.locator('.session-switcher')).toHaveAttribute('data-layout', 'cards');
  await expect(dialog.locator('.session-choice-name').first()).toHaveCSS('display', 'block');
  await expect(dialog.locator('.session-choice-destination').first()).toHaveCSS('display', 'block');
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const card = dialog.locator('.session-choice').first();
  if ((page.viewportSize()?.width ?? 1280) > 600) {
    const left = await card.boundingBox(), right = await dialog.locator('.session-choice').nth(1).boundingBox();
    expect(right!.y).toBe(left!.y);
    expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width);
  }
  const bounds = await card.boundingBox();
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('tab', {name: /Local terminal/}).nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', {name: /Local terminal/})).toHaveCount(2);
  await page.getByRole('button', {name: 'Switch terminal session', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Switch terminal session'}).locator('.session-choice').first()).toHaveAttribute('aria-current', 'true');
});

test('invalid persisted layout falls back to list and reset clears the cards choice', async ({page}) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('lazysh.preferences.v1', JSON.stringify({version: 1, sessionLayout: '<invalid>'})));
  await page.reload();
  const dialog = await openSessions(page);
  await expect(dialog.locator('.session-switcher')).toHaveAttribute('data-layout', 'list');
  await page.keyboard.press('Escape');
  await (await workspaceControl(page,'Preferences')).click();
  await openPreferenceCategory(page,'Appearance');
  const layout = page.getByRole('combobox', {name: 'Session switcher layout', exact: true});
  await layout.selectOption('cards');
  await openPreferenceCategory(page,'Reset');
  await page.getByRole('button', {name: 'Reset preferences', exact: true}).click();
  await openPreferenceCategory(page,'Appearance');
  await expect(layout).toHaveValue('list');
  await closePreferences(page);
  await page.getByRole('button', {name: 'Switch terminal session', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Switch terminal session'}).locator('.session-switcher')).toHaveAttribute('data-layout', 'list');
});

for (const width of [360, 384, 393, 412]) {
  test(`terminal and special keys fit a ${width}px viewport before and after keyboard-sized shrink`, async ({page}) => {
    await page.setViewportSize({width, height: 844});
    await page.goto('/');
    await openSessions(page);
    await page.keyboard.press('Escape');
    const rows = () => page.evaluate(() => (window as Window & {terminalSizes: {rows: number}[]}).terminalSizes.at(-1)?.rows ?? 0);
    await expect.poll(rows).toBeGreaterThan(0);
    const originalRows = await rows();
    for (const height of [420, 844]) {
      await page.setViewportSize({width, height});
      const canvas = page.locator('.terminal-canvas:visible');
      const keys = page.locator('.terminal-keys:visible');
      await expect(keys).toBeVisible();
      for (const element of [page.locator('.app-viewport'), page.locator('.workspace'), canvas, keys]) {
        const bounds = (await element.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      }
      await expect(keys.getByRole('button', {name: 'esc', exact: true})).toBeInViewport();
      await expect(keys.getByRole('button', {name: 'tab', exact: true})).toBeInViewport();
      if (height === 420) await expect.poll(rows).toBeLessThan(originalRows);
      else await expect.poll(rows).toBe(originalRows);
    }
  });
}

for (const width of [360, 412]) for (const fontSize of [14, 32]) {
  test(`phone composer covers terminal output without resizing it at ${width}px width and ${fontSize}px text`, async ({page}) => {
    await page.addInitScript(size => localStorage.setItem('lazysh.preferences.v1', JSON.stringify({version: 1, fontSize: size})), fontSize);
    await page.setViewportSize({width, height: 844});
    await page.goto('/');
    await openSessions(page);
    await page.keyboard.press('Escape');
    const canvas = page.locator('.terminal-canvas:visible');
    const grid = () => canvas.evaluate(element => {
      const screen = element.querySelector('.xterm-screen')!;
      return {width: screen.clientWidth, height: screen.clientHeight};
    });
    const expectFittedRows = () => expect.poll(() => canvas.evaluate(element => {
      const screen = element.querySelector('.xterm-screen')!;
      return screen.clientHeight > 0 && screen.clientHeight <= element.clientHeight;
    })).toBe(true);
    await expectFittedRows();
    const sizes = () => page.evaluate(() => (window as unknown as {terminalSizes: unknown[]}).terminalSizes.length);
    await expect(page.getByRole('button', {name: 'Compose', exact: true})).toHaveCount(1);
    await page.getByRole('button', {name: 'Compose', exact: true}).click();
    const composer = page.locator('.terminal-compose:visible');
    const editor=composer.getByRole('textbox',{name:'Compose text',exact:true});
    await expect(editor).toBeFocused();
    const frozen = await grid(), resizes = await sizes();
    const draft='Owned composer draft';
    const longDraft=Array.from({length:40},(_,index)=>`Draft line ${index} wraps with enough words to fill the editor`).join('\n');
    for (const height of [420, 844]) {
      await page.setViewportSize({width, height});
      // The sheet replaces output and the key row; the terminal grid and PTY keep their size underneath.
      const keys = page.locator('.terminal-pane:visible .terminal-keys');
      if (test.info().project.name === 'phone') await expect(keys).toBeHidden(); else await expect(keys).toBeVisible();
      const stage = (await page.locator('.terminal-stage:visible').boundingBox())!;
      await expect.poll(() => composer.boundingBox()).toEqual(stage);
      expectInViewport(stage,width,height);
      await editor.fill(longDraft);
      const field = (await editor.boundingBox())!;
      expect(field.height).toBeGreaterThanOrEqual(height === 420 ? 96 : 400);
      expect(await editor.evaluate(node=>node.scrollHeight>node.clientHeight && node.scrollWidth<=node.clientWidth)).toBe(true);
      const actionBounds = [];
      for (const name of ['Close composer', 'Clear draft', 'Insert', 'Send']) {
        const action = composer.getByRole('button', {name, exact: true});
        await expect(action).toBeInViewport();
        await expect(action.locator('svg')).toHaveCount(1);
        expect(await action.textContent()).toBe(name === 'Send' || name === 'Insert' ? name : '');
        const bounds = (await action.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.y).toBeGreaterThanOrEqual(field.y + field.height);
        expectInViewport(bounds,width,height);
        actionBounds.push(bounds);
      }
      for (let index = 1; index < actionBounds.length; index++) expect(actionBounds[index-1].x + actionBounds[index-1].width).toBeLessThanOrEqual(actionBounds[index].x);
      await page.screenshot({path:test.info().outputPath(`composer-${width}-${fontSize}-${height}.png`)});
      expect(await grid()).toEqual(frozen);
      expect(await sizes()).toBe(resizes);
    }
    await editor.fill(draft);
    await editor.press('Escape');
    await expect(composer).toHaveCount(0);
    await expect(canvas.locator('.xterm-helper-textarea')).toBeFocused();
    await expectFittedRows();
    expect(await sizes()).toBe(resizes);
    await page.getByRole('button', {name: 'Compose', exact: true}).click();
    await expect(editor).toHaveValue(draft);
  });
}

test('visible-screen challenge oracle requires dismissal after a held native clipboard paste refocuses', async ({page}) => {
  await page.goto('/');
  await openSessions(page);
  await page.keyboard.press('Escape');
  const observation = await page.evaluate(async () => {
    const modulePath = '/src/xterm/terminal.ts';
    const {createTerminal} = await import(modulePath);
    const clipboardPath = '/src/deviceClipboard.ts';
    const {readClipboardText} = await import(clipboardPath);
    // An isolated terminal fixture; this never injects into a connected application session.
    const terminal = createTerminal(), element = document.createElement('div');
    element.style.cssText = 'position:fixed;inset:0;width:400px;height:84px';
    document.body.append(element);
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const expected = 'OWNED_EXPANDED_OUTPUT', prompt = 'OWNED_PROMPT>';
    const combined = (text: string) => text.includes(expected) && text.lastIndexOf(prompt) > text.indexOf(expected);
    const originalInvoke = window.nativeFixtureInvoke;
    let resolveRead!: (value: unknown) => void, requested!: () => void;
    const request = new Promise<void>(resolve => { requested = resolve; });
    window.nativeFixtureInvoke = (command, args, options) => {
      if (command === 'clipboard_is_android') return Promise.resolve(true);
      if (command === 'clipboard_read') { requested(); return new Promise(resolve => { resolveRead = resolve; }); }
      return originalInvoke(command, args, options);
    };
    try {
      terminal.open(element); terminal.resize(80, 4);
      // Model the externally imposed docked-IME row budget on actual focus. No
      // connected session or backend receives this isolated fixture's bytes.
      element.querySelector('.xterm-helper-textarea')!.addEventListener('focus', () => terminal.resize(80, 1));
      const paste = readClipboardText(new AbortController().signal).then(text => {
        terminal.paste(text); terminal.focus();
      });
      await request;
      terminal.resize(80, 4); // Early dismissal while the native read is still held.
      resolveRead({kind: 'text', text: 'literal clipboard fixture'});
      await paste; await frame();
      await new Promise<void>(resolve => terminal.write(`${expected}\r\n${prompt}`, resolve));
      await frame();
      const oneRow = terminal.rows;
      const clipped = combined(element.querySelector('.xterm-screen')!.textContent ?? '');
      const lines = Array.from({length: terminal.buffer.active.length}, (_, index) => terminal.buffer.active.getLine(index)?.translateToString() ?? '').join('\n');
      terminal.resize(80, 4); await frame(); // Dismiss only after read/paste/focus acknowledgement.
      return {oneRow, clipped, bufferRetained: combined(lines), expanded: combined(element.querySelector('.xterm-screen')!.textContent ?? '')};
    } finally { window.nativeFixtureInvoke = originalInvoke; terminal.dispose(); element.remove(); }
  });
  expect(observation).toEqual({oneRow: 1, clipped: false, bufferRetained: true, expanded: true});
});

test('desktop session shortcuts switch, open, create and close sessions, and a focused terminal keeps its shell chords', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Hardware keyboard chords');
  await page.addInitScript(() => {
    const calls: {command: string; args: Record<string, unknown>}[] = [];
    Object.assign(window, {fixtureCalls: calls});
    const fixture = window.nativeFixtureInvoke;
    window.nativeFixtureInvoke = async (command, args, options) => {
      calls.push({command, args});
      return command === 'local_write' ? undefined : fixture(command, args, options);
    };
  });
  await page.goto('/');
  const switcher = await openSessions(page);
  await page.keyboard.press('Escape');
  const tabs = page.locator('.session-tabs [role="tab"]');
  const selected = (index: number) => expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
  await selected(1);

  // The focused terminal answers Ctrl/Cmd+digit but keeps Ctrl+O and Ctrl+W for the shell.
  await page.locator('.terminal-canvas:visible').click();
  await expect(page.locator('.terminal-canvas:visible .xterm-helper-textarea')).toBeFocused();
  await page.keyboard.press('Control+1');
  await selected(0);
  await page.keyboard.press('Control+2');
  await selected(1);
  await page.keyboard.press('Control+9');
  await selected(1);
  await page.keyboard.press('Meta+1');
  await selected(0);
  await page.keyboard.press('Control+o');
  await page.keyboard.press('Control+w');
  await expect(switcher).toBeHidden();
  await expect(tabs).toHaveCount(2);

  // Away from the terminal the same chords open the switcher, start a connection and close the active session.
  await tabs.first().focus();
  await page.keyboard.press('Control+o');
  await expect(switcher).toBeVisible();
  await page.keyboard.press('Escape');
  await tabs.first().focus();
  await page.keyboard.press('Control+n');
  await expect(page.getByRole('dialog', {name: /host/i})).toBeVisible();
  await page.keyboard.press('Escape');
  await tabs.first().focus();
  await page.keyboard.press('Control+w');
  await expect(tabs).toHaveCount(1);
  await selected(0);

  const calls = await page.evaluate(() => (window as unknown as {fixtureCalls: {command: string; args: Record<string, unknown>}[]}).fixtureCalls);
  expect(calls.filter(call => call.command === 'local_write').map(call => call.args.data)).toEqual(['\x0f', '\x17']);
  expect(calls.filter(call => call.command === 'local_disconnect').map(call => call.args.sessionId)).toEqual(['local:fixture-1']);
});

test('the shortcut palette closes when switching connected sessions',async({page})=>{
  await page.goto('/');
  const switcher=await openSessions(page);
  await switcher.locator('.session-choice').first().click();
  await openShortcutPalette(page);
  await expect(page.getByRole('dialog',{name:'Shortcut palette'})).toBeVisible();
  await page.getByRole('button',{name:'Switch terminal session',exact:true}).click();
  await page.getByRole('dialog',{name:'Switch terminal session'}).locator('.session-choice').nth(1).click();
  await expect(page.getByRole('dialog',{name:'Shortcut palette'})).toHaveCount(0);
  await page.getByRole('button',{name:'Switch terminal session',exact:true}).click();
  await page.getByRole('dialog',{name:'Switch terminal session'}).locator('.session-choice').first().click();
  await expect(page.getByRole('dialog',{name:'Shortcut palette'})).toHaveCount(0);
});
