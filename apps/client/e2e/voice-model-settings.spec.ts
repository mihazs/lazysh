import {expect,test} from '@playwright/test';
import {cloudVoiceFixture as fixture} from './fixtures/cloudVoice';
import {closePreferences} from './fixtures/workspaceControl';

test('Dictation models are reachable in Preferences from Dictate on phone and desktop',async({page})=>{
  await fixture(page);
  const labels=await page.evaluate(async()=>{const {t}=await import('/src/i18n/core.ts');return {preferences:t('appPreferences'),manage:t('voiceManageModels'),title:t('voiceModelSettingsTitle'),import:t('voiceImportModel')};});
  await page.getByRole('button',{name:labels.manage,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:labels.preferences,exact:true});
  const row=dialog.getByRole('button',{name:labels.title,exact:true}),control=dialog.getByLabel(labels.import);
  await expect(row.or(control).first()).toBeVisible();
  if(!await control.isVisible())await row.click();
  await expect(control).toBeEnabled();
  await closePreferences(page);
  await expect(page.getByRole('button',{name:'Record speech',exact:true})).toBeVisible();
});
