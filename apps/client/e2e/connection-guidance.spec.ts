import {expect,test} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';

test('explains connection failures and keeps a changed host key blocked',async({page},testInfo)=>{
  await installNativeBridge(page);
  await page.addInitScript(()=>{
    const calls:string[]=[];
    (window as unknown as {connectionCalls:string[]}).connectionCalls=calls;
    let attempts=0;
    window.nativeFixtureInvoke=async(command:string)=>{
      calls.push(command);
      if(command==='list_hosts')return [{id:'owned',name:'Owned host',hostname:'fixture.invalid',username:'user',port:22,transport:'ssh',fingerprint:'SHA256:saved'}];
      if(command==='local_capability')return {available:false,reason:'fixture'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='has_credentials')return false;
      if(command==='cancel_credential_auth'||command.startsWith('plugin:event|'))return;
      if(command==='connect') {
        attempts++;
        if(attempts===1)throw {kind:'ssh_error',connectReason:'refused',message:'synthetic refusal'};
        throw {kind:'host_key_changed',fingerprint:'SHA256:offered',message:'synthetic changed key'};
      }
      throw new Error(`Unexpected fixture command: ${command}`);
    };
  });
  await page.goto('/');
  if(testInfo.project.name==='phone')await page.getByRole('button',{name:'Open hosts',exact:true}).click();
  await page.getByRole('button',{name:'Connect to Owned host',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Connect to Owned host',exact:true});
  await dialog.getByLabel('Password',{exact:true}).fill('synthetic-password');
  await dialog.getByRole('button',{name:'Connect',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('Connection refused');
  const details=dialog.locator('details').filter({hasText:'Technical details'});
  await expect(details).not.toHaveAttribute('open','');
  await details.locator('summary').click();
  await expect(details).toContainText('synthetic refusal');
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {connectionCalls:string[]}).connectionCalls.filter(call=>call==='connect').length)).toBe(1);
  await dialog.getByRole('button',{name:'Retry',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('Connection blocked');
  await expect(dialog.locator('details').filter({hasText:'Technical details'})).not.toHaveAttribute('open','');
  await dialog.getByText('Review offered host key').click();
  await expect(dialog.getByText('SHA256:offered')).toBeVisible();
  await expect(dialog.getByText('SHA256:saved')).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Trust key and connect'})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as unknown as {connectionCalls:string[]}).connectionCalls)).not.toContain('trust_host_key');
  await dialog.getByRole('button',{name:'Edit host',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Edit host',exact:true})).toBeVisible();
  await expect(page.getByLabel('Password',{exact:true})).toHaveCount(0);
});
