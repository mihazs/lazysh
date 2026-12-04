import {expect, test} from '@playwright/test';
import type {mountHostBrowserInput} from './fixtures/HostBrowserHarness';

declare global {interface Window {hostBrowserInput: ReturnType<typeof mountHostBrowserInput>}}

test.use({headless: true});

test('device paste does not reach the host browser keyboard', async ({page, context}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.evaluate(async () => {
    window.hostBrowserInput = (await import('/e2e/fixtures/HostBrowserHarness.tsx')).mountHostBrowserInput();
    await navigator.clipboard.writeText('owned paste fixture');
  });
  const ordinary = page.locator('.host-browser-input-fixture textarea');
  await page.evaluate(() => { const field = document.createElement('textarea'); field.id = 'paste-control'; document.body.append(field); });
  await page.locator('#paste-control').focus();
  await page.keyboard.press('Control+V');
  await expect(page.locator('#paste-control')).toHaveValue('owned paste fixture');
  await page.getByRole('switch', {name: 'Control'}).click();
  await page.getByRole('button', {name: 'Keyboard'}).click();
  await expect(ordinary).toBeFocused();
  await page.keyboard.press('Control+V');
  await expect(ordinary).toHaveValue('');
  expect(await page.evaluate(() => window.hostBrowserInput.messages)).toEqual([]);
  await page.keyboard.insertText('typed');
  expect(await page.evaluate(() => window.hostBrowserInput.messages)).toEqual([{type: 'text', text: 'typed'}]);
});
