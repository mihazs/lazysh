import {expect,test} from '@playwright/test';
import {cloudVoiceFixture as fixture} from './fixtures/cloudVoice';
import {closePreferences,workspaceControl} from './fixtures/workspaceControl';

test('Dictation models are reachable in Preferences from Dictate on phone and desktop',async({page})=>{
  await fixture(page);
  const labels=await page.evaluate(async()=>{const {t}=await import('/src/i18n/core.ts');return {preferences:t('appPreferences'),manage:t('voiceManageModels'),title:t('voiceModelSettingsTitle'),import:t('voiceImportModel'),apple:t('voiceAppleSettingsTitle'),install:t('voiceDownloadAppleLanguage'),parakeet:t('voiceParakeetSettingsTitle')};});
  await page.getByRole('button',{name:labels.manage,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:labels.preferences,exact:true});
  const row=dialog.getByRole('button',{name:labels.title,exact:true}),control=dialog.getByLabel(labels.import);
  await expect(row.or(control).first()).toBeVisible();
  if(!await control.isVisible())await row.click();
  await expect(control).toBeEnabled();
  await expect(dialog.getByRole('region',{name:labels.parakeet,exact:true})).toBeVisible();
  // Apple language assets live on the same page; the synthetic native reports them unavailable, so install stays off.
  await expect(dialog.getByRole('region',{name:labels.apple,exact:true}).getByText('Synthetic fixture.')).toBeVisible();
  await expect(dialog.getByRole('button',{name:labels.install,exact:true})).toBeDisabled();
  await closePreferences(page);
  await expect(page.getByRole('button',{name:'Record speech',exact:true})).toBeVisible();
});

test('the host browser Data saver is set in Preferences without its host settings on phone and desktop',async({page})=>{
  await fixture(page);
  await (await workspaceControl(page,'Preferences')).click();
  const dialog=page.getByRole('dialog',{name:'Preferences',exact:true});
  await dialog.getByRole('button',{name:'Connections',exact:true}).click();
  const saver=dialog.getByRole('checkbox',{name:'Data saver',exact:true});
  await saver.check();
  expect(await page.evaluate(()=>localStorage.getItem('lazysh.hostBrowserDataSaver.v1'))).toBe('true');
});
