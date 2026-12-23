import {randomBytes} from 'node:crypto';
import {expect,it} from 'vitest';
import {startOwnedWebdav} from '../mobile-e2e/support/webdav';
import {SshFixture} from '../../../tests/support/sshFixture';
import {NativeGui} from './fixture';
import {openOwnedRememberedSsh,ownedSshGui,workspaceAction} from './sshUi';

// Encrypted sync through the real desktop Sync panel, the Secret Service and an owned HTTPS WebDAV server (#17). It needs a
// `sync-tls-acceptance` build, which trusts the server's own CA for 127.0.0.1; published builds keep the web PKI roots.

const fixture=ownedSshGui();
const SETTINGS='lazysh-settings-v1.age',CREDENTIALS='lazysh-credentials-v1.age';
const HOST='Owned SSH GUI host';

async function syncPanel(gui:NativeGui) {
  await workspaceAction(gui,'Open encrypted sync');
  const panel=await gui.browser!.$('section[aria-label="Encrypted sync"]');await panel.waitForDisplayed();
  const button=(name:string)=>panel.$(`button=${name}`);
  return {
    button,
    click:async(name:string)=>{const found=await button(name);await found.waitForClickable();await found.click();},
    // WebKitWebDriver reports a button inside a disabled fieldset as enabled, so ask the page.
    enabled:async(name:string)=>gui.browser!.execute(node=>!(node as unknown as Element).matches(':disabled'),await button(name)),
    status:(text:string)=>gui.browser!.waitUntil(async()=>await (await panel.$('[role="status"]')).getText().catch(()=>'')===text,{timeout:30_000,timeoutMsg:`Sync did not report: ${text}`}),
    async configure(account:{url:string;username:string;password:string},recoveryKey:string,enabled:{settings:boolean;credentials:boolean}) {
      const field=(label:string)=>panel.$(`label*=${label}`).$('input');
      await (await field('WebDAV directory')).setValue(account.url);
      await (await field('WebDAV username')).setValue(account.username);
      await (await field('WebDAV password')).setValue(account.password);
      await (await field('Recovery key from another device')).setValue(recoveryKey);
      for(const [label,wanted] of [['Enable settings sync',enabled.settings],['Enable credentials sync',enabled.credentials]] as const) {
        const box=await field(label);
        if(await box.isSelected()!==wanted)await box.click();
      }
      await this.click('Configure sync');
      await this.status('Encrypted sync configured. Nothing has been uploaded.');
    },
  };
}

it.skipIf(process.env.LAZYSH_DESKTOP_SYNC!=='1')('keeps both sync categories opt-in, uploads only ciphertext, and imports a saved credential into a second install',async()=>{
  const webdav=await startOwnedWebdav();
  try {
    const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
    const recoveryKey=`LAZYSH-SYNC-V1-${randomBytes(32).toString('hex')}`;
    const source=fixture.gui=await NativeGui.startWithSyncRoot(webdav.ca);
    await openOwnedRememberedSsh(source,ssh as SshFixture);
    await source.assertDisposableCredential('saved');
    let sync=await syncPanel(source);
    const put=()=>webdav.requests.filter(({method})=>method==='PUT').map(({name})=>name);
    const ciphertext=(name:string)=>{
      const body=webdav.objects.get(name)!.body;
      expect(body.subarray(0,32).toString('latin1')).toMatch(/^age-encryption\.org\/v1\n-> scrypt /);
      for(const secret of [HOST,ssh.privateKey,ssh.username,recoveryKey,webdav.password])expect(body.includes(secret)).toBe(false);
    };

    await sync.configure(webdav,recoveryKey,{settings:true,credentials:false});
    expect([await sync.enabled('Upload settings'),await sync.enabled('Upload credentials'),await sync.enabled('Preview remote credentials')]).toEqual([true,false,false]);
    expect(webdav.requests).toEqual([]);
    await sync.click('Upload settings');await sync.status('Encrypted settings uploaded.');
    expect([...webdav.objects.keys()]).toEqual([SETTINGS]);ciphertext(SETTINGS);

    const before=webdav.requests.length;
    await sync.configure(webdav,recoveryKey,{settings:false,credentials:true});
    expect([await sync.enabled('Upload settings'),await sync.enabled('Upload credentials')]).toEqual([false,true]);
    expect(webdav.requests).toHaveLength(before);
    await sync.click('Upload credentials');await sync.status('Encrypted credentials uploaded.');
    expect(put()).toEqual([SETTINGS,CREDENTIALS]);ciphertext(CREDENTIALS);

    // A second install has its own private profile and an empty Secret Service.
    fixture.gui=undefined;await source.stop();
    const destination=fixture.gui=await NativeGui.startWithSyncRoot(webdav.ca);
    await destination.assertDisposableCredential('empty');
    sync=await syncPanel(destination);
    await sync.configure(webdav,recoveryKey,{settings:false,credentials:true});
    await sync.click('Preview remote credentials');
    const review=await destination.browser!.$('section[aria-label="Review sync changes"]');await review.waitForDisplayed({timeout:30_000});
    const reviewed=await review.$(`article*=${HOST}`);
    expect(await reviewed.getText()).toContain('Import saved credentials.');
    expect(await reviewed.getText()).toContain(ssh.fingerprint);
    // Only the enrollment is stored until the review is applied; then the imported credential joins it.
    expect(await destination.disposableCredentialItems()).toHaveLength(1);
    await sync.click('Apply reviewed changes');await sync.status('Imported 1 host and 1 credential entry.');
    expect(await destination.disposableCredentialItems()).toHaveLength(2);
    expect(put()).toEqual([SETTINGS,CREDENTIALS]);
  } finally {await webdav.stop();}
},240_000);
