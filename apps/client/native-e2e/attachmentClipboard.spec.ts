import {expect,it} from 'vitest';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {NativeGui} from './fixture';
import {SshFixture} from '../../../tests/support/sshFixture';
import {openOwnedSsh,ownedSshGui,typeText,workspaceAction} from './sshUi';

const fixture=ownedSshGui();

it('uploads the X clipboard image from Attachments and pastes its host path into the SSH PTY',async()=>{
  // `companion` gives the plain SSH host an SFTP subsystem and its own root, so the default /tmp upload stays owned.
  const ssh=fixture.ssh=await SshFixture.start(undefined,{companion:true,privateTtyGroup:true});
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal}=await openOwnedSsh(gui,ssh);
  gui.stage='owned raw PTY receiver';
  await terminal.click();await typeText(browser,`stty raw -echo; printf 'RAW%s\\n' READY; exec cat > received\n`);
  await browser.waitUntil(async()=>(await terminal.getText()).includes('RAWREADY'),{timeout:20_000,timeoutMsg:'Owned raw receiver was not ready'});
  gui.stage='owned clipboard image';
  const png=await readFile(new URL('../src-tauri/fixtures/theme-qr.png',import.meta.url));
  await gui.seedClipboardImage(png);
  await workspaceAction(gui,'Attach');
  const panel=await browser.$('section[aria-label="Host attachments"]');await panel.waitForDisplayed();
  const paste=await panel.$('button=Paste clipboard image');await paste.waitForDisplayed();await paste.click();
  const upload=await panel.$('button=Upload attachment');
  await upload.waitForDisplayed({timeout:15_000,timeoutMsg:'The clipboard image was not staged'});await upload.click();
  const hostPath=await panel.$('.attachment-completed input');await hostPath.waitForDisplayed({timeout:30_000});
  const quoted=await hostPath.getValue();
  const match=/^'(\/tmp\/lazysh-[a-f0-9]+-clipboard-\d+\.png)'$/.exec(quoted);
  expect(match,quoted).not.toBeNull();
  expect(await readFile(join(ssh.directory,'namespace-root',match![1]))).toEqual(png);
  gui.stage='owned uploaded path paste';
  await (await panel.$('button=Paste uploaded path')).click();
  // The exact bytes, with no Enter.
  await browser.waitUntil(async()=>await readFile(join(ssh.directory,'received'),'utf8')===quoted,{timeout:20_000,timeoutMsg:'The PTY did not receive the uploaded path'});
  expect(gui.connections).toBe(0);
});
