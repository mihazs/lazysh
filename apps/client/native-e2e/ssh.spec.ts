import {expect,it,vi} from 'vitest';
import {chmod,copyFile,mkdir,readFile,readlink,readdir,realpath,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {identity,descendants,type OwnedPid} from '../../../tests/support/ownedProcess';
import {OwnedSshRelay} from './sshRelay';
import {recordedReader} from './recordedReader';
import * as socketOwners from './socketOwner';
import {NativeGui} from './fixture';
import {prepareRecordedConversation,recordedCompanionBytes} from '../../../tests/support/recordedConversation';
import {SshFixture,listening,sshCommand,reportOwnedSshPromptFailure} from '../../../tests/support/sshFixture';
import {HerdrFixture,herdrTools} from '../../../tests/support/androidHerdr';
import {expectManagedHerdrClient,openOwnedSsh,challengeOwnedSsh,disconnectOwnedSsh,finishOwnedHerdr,ownedSshGui,enterOwnedKey,openOwnedRememberedSsh,openOwnedRememberedMosh,openOwnedSshWith,typeText,waitForHerdrFocus,workspaceAction,startOwnedReceiver} from './sshUi';

const fixture=ownedSshGui();

async function ownedMoshFixture() {
  const binary=await realpath(process.env.LAZYSH_NATIVE_MOSH_SERVER??(await sshCommand('locate owned Mosh server','sh',['-c','command -v mosh-server'])).trim());
  return fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true,moshBinary:binary});
}

async function ownedMoshHerdr(managedBinary?:string) {
  fixture.captureSafe=false;
  const binary=process.env.LAZYSH_NATIVE_MOSH_SERVER;
  if(!binary)throw new Error('Explicit pinned Mosh binary required');
  const tools=herdrTools();
  if(managedBinary)tools.herdrBinary=managedBinary;
  return fixture.ssh=await HerdrFixture.start(tools,binary);
}

/** A fresh owned Herdr server and GUI with the saved Herdr default entered through Mosh. */
async function openOwnedHerdrMosh(managedBinary?:string) {
  const herdr=await ownedMoshHerdr(managedBinary);
  const managed=managedBinary?await herdr.installManagedBinary(managedBinary):undefined;
  const gui=fixture.gui=await NativeGui.start();
  const connected=await openOwnedSsh(gui,herdr.ssh,'mosh',undefined,{kind:'herdr',name:herdr.name,...(managed?{backend:'managed'}:{})});
  if(managed)await expectManagedHerdrClient(connected.browser,herdr,managed,'mosh');
  return {herdr,gui,...connected};
}

it('trusts the exact ephemeral server and types a non-echoable challenge through the bundled SSH terminal',async()=>{
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const control=await ssh.client();
  control.child.stdin!.end(`${ssh.challenge}\nexit\n`);
  const output=await control.finish('owned namespace SSH preflight',5000);
  expect(output.includes(ssh.prompt)).toBe(true);
  expect(output.includes(ssh.expected)).toBe(true);
  const gui=fixture.gui=await NativeGui.start();
  const {terminal,owner}=await openOwnedSsh(gui,ssh);
  fixture.captureSafe=true;
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  await disconnectOwnedSsh(gui,terminal);
});

// Auto tries Mosh, then Eternal Terminal, on the verified SSH connection and keeps that SSH terminal when neither helper starts.
it('falls back from Auto to the trusted SSH terminal and says why Mosh and Eternal Terminal were skipped',async()=>{
  fixture.captureSafe=false;
  // `companion` makes the fixture run exec requests, so a missing helper exits at once instead of hanging on its shell.
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true,companion:true});
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal,owner}=await openOwnedSshWith(gui,ssh,async connect=>{
    await (await connect.$('.connection-options summary')).click();
    await (await connect.$('.connection-options select')).selectByAttribute('value','auto');
    await (await (await connect.$('label*=Mosh server path')).$('input')).setValue(join(ssh.directory,'absent-mosh-server'));
    await (await (await connect.$('label*=ET terminal path')).$('input')).setValue(join(ssh.directory,'absent-etterminal'));
    await enterOwnedKey(gui,ssh,connect);
  });
  fixture.captureSafe=true;
  const notice=await browser.$('.browser-banner[role="status"]');await notice.waitForDisplayed();
  const text=await notice.getText();
  expect(text).toContain('Auto selected SSH.');
  expect(text).toContain('Mosh: Mosh server failed to start.');
  expect(text).toContain('Eternal Terminal: ET helper did not start.');
  expect(text.indexOf('Mosh:')).toBeLessThan(text.indexOf('Eternal Terminal:'));
  // The terminal that stays is the original verified SSH shell, not a relaunched one.
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  await disconnectOwnedSsh(gui,terminal);
});

// Reads the shared synthetic Codex and OpenCode V1/V2 records, then the recorded plan, question,
// turn-state, Markdown and thinking pages, through the source-built companion over real SSH.
it('reads synthetic recorded Codex, OpenCode V1 and V2 conversations and their cards through native SSH without replacing its terminal',async()=>{
  fixture.captureSafe=false;
  const root=join(import.meta.dirname,'../../..'),companion=await recordedCompanionBytes(process.env.LAZYSH_TEST_AGENT_BIN);
  const ssh=fixture.ssh=await SshFixture.start(undefined,{companion:true,privateTtyGroup:true});
  const recorded=await prepareRecordedConversation(ssh,root,companion),sources=recorded.metadata.sources,cards=recorded.metadata.cards;
  expect(sources.map(source=>source.agent)).toEqual(['codex','opencode','opencode']);expect(cards).toHaveLength(8);
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal,owner}=await openOwnedSsh(gui,ssh),terminalId=terminal.elementId;
  await challengeOwnedSsh(gui,ssh,terminal,owner);fixture.captureSafe=true;
  gui.stage='owned synthetic recorded Conversation';await workspaceAction(gui,'Transcript');
  const {open,awaitPage,unchanged}=recordedReader(gui,owner);
  let expected:{role:string;text:string}[]=[];
  for(const source of sources){
    expected=source.messages;await open(source);
    await awaitPage(`Synthetic ${source.agent} conversation did not match its records`,'messages',expected);
    await unchanged();
  }
  gui.stage='owned recorded reader Home and Refresh';
  const draft=await browser.$('form.chat-composer textarea'),text='Owned unsent recorded Conversation draft';await draft.setValue(text);
  // Two synthetic messages fit the default desktop window; a shorter window makes the reader overflow.
  await browser.setWindowSize(1200,520);
  const region=await browser.$('.chat-panel .chat-conversation-messages');await region.scrollIntoView({block:'start'});await region.click();await browser.keys('Home');
  await browser.waitUntil(async()=>await browser.execute(()=>{const r=document.querySelector('.chat-panel .chat-conversation-messages');return !!r&&document.activeElement===r&&r.scrollHeight>r.clientHeight&&r.scrollTop===0;}),
    {timeout:5000,timeoutMsg:'Recorded reader did not overflow and settle at Home'}).catch(async primary=>{
    console.info('Owned recorded reader position',await browser.execute(()=>{const r=document.querySelector('.chat-panel .chat-conversation-messages');
      return JSON.stringify(r&&{focused:document.activeElement===r,top:r.scrollTop,height:r.clientHeight,total:r.scrollHeight,window:[innerWidth,innerHeight]});}).catch(()=>'unavailable'));
    throw primary;
  });
  // Refresh must disable its button and enable it again; old attribute values catch both changes in one callback.
  expect(await browser.execute(()=>{
    const button=document.querySelector<HTMLButtonElement>('.chat-panel button[aria-label="Refresh new messages"]');
    if(!button||button.disabled)return false;
    const state={started:false,settled:false};(window as unknown as {__ownedRecordedRefresh?:typeof state}).__ownedRecordedRefresh=state;
    new MutationObserver(records=>{if(records.some(record=>record.oldValue===null))state.started=true;if(state.started&&!button.disabled)state.settled=true;})
      .observe(button,{attributes:true,attributeFilter:['disabled'],attributeOldValue:true});
    return true;
  })).toBe(true);
  await (await browser.$('.chat-panel button[aria-label="Refresh new messages"]')).click();
  await browser.waitUntil(async()=>await browser.execute(()=>(window as unknown as {__ownedRecordedRefresh?:{settled:boolean}}).__ownedRecordedRefresh?.settled===true),
    {timeout:20_000,timeoutMsg:'Recorded Refresh did not start and settle'});
  await awaitPage('Recorded Refresh changed the exact messages','messages',expected);
  expect(await browser.execute(()=>document.querySelector('.chat-panel .chat-conversation-messages')?.scrollTop)).toBe(0);expect(await draft.getValue()).toBe(text);
  await (await browser.$('button=Stage in terminal')).click();await terminal.waitForDisplayed();
  expect((await browser.$('.terminal-canvas .xterm-screen')).elementId).toBe(terminalId);
  const staged=await browser.$('.terminal-compose textarea');await staged.waitForDisplayed();expect(await staged.getValue()).toBe(text);expect(await terminal.getText()).not.toContain(text);
  await (await browser.$('button[aria-label="Close composer"]')).click();
  await workspaceAction(gui,'Transcript');
  for(const card of cards){
    gui.stage=`owned recorded cards: ${card.label}`;await open(card);
    await awaitPage(`Recorded cards did not render: ${card.label}`,'cards',card.checks);
    await unchanged();
  }
  await workspaceAction(gui,'Terminal');await terminal.waitForDisplayed();
  expect((await browser.$('.terminal-canvas .xterm-screen')).elementId).toBe(terminalId);
  await challengeOwnedSsh(gui,ssh,terminal,owner,'AFTER_WORKSPACES');
  expect(await browser.getWindowHandles()).toHaveLength(1);
  await recorded.verify();
  await disconnectOwnedSsh(gui,terminal);
},240_000);

it('pans the expanded D-pad through one native held pointer and stops bytes in its original SSH receiver',async()=>{
  fixture.captureSafe=false;
  const tools=herdrTools(),ssh=fixture.ssh=await SshFixture.start(tools);
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal,owner}=await openOwnedSsh(gui,ssh);
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  gui.stage='owned D-pad preference';
  await workspaceAction(gui,'Preferences');
  const settings=await browser.$('[role="dialog"][aria-label="Preferences"]');await settings.waitForDisplayed();
  await (await settings.$('button[data-settings-target="input"]')).click();
  await (await settings.$('button[data-settings-target="preferencesToolbarKeysAndOrder"]')).click();
  await (await settings.$('button=Add dpad')).click();
  await (await settings.$('button[aria-label="Close Preferences"]')).click();await settings.waitForDisplayed({reverse:true});
  await (await browser.$('button=dpad')).click();
  const up=await browser.$('.terminal-dpad button[aria-label="D-pad up"]');await up.waitForDisplayed();
  expect(await up.getAttribute('aria-pressed')).toBeNull();
  const {bytes,image,imageHash}=await startOwnedReceiver(gui,ssh,terminal,tools.receiverBinary,'D-pad');
  fixture.captureSafe=true;
  await up.click();
  await browser.waitUntil(async()=>(await bytes()).equals(Buffer.from('\x1b[A')),{timeout:3000,timeoutMsg:'Owned D-pad tap did not arrive once'});
  const phases=[
    {x:0,y:0,pattern:/^(?:\x1b\[A){3,32}$/},
    {x:-24,y:0,pattern:/^(?:\x1b\[A){3,32}(?:\x1b\[D){2,32}$/},
    {x:0,y:24,pattern:/^(?:\x1b\[A){3,32}(?:\x1b\[D){2,32}(?:\x1b\[B){2,32}$/},
    {x:24,y:0,pattern:/^(?:\x1b\[A){3,32}(?:\x1b\[D){2,32}(?:\x1b\[B){2,32}(?:\x1b\[C){2,32}$/},
  ];
  const valid='\x1b[A'.repeat(3)+'\x1b[D'.repeat(2)+'\x1b[B'.repeat(2)+'\x1b[C'.repeat(2);
  expect(phases[3].pattern.test(valid)).toBe(true);
  for(const invalid of [valid+'\x1b[A',valid.replace('\x1b[D','\x1b[C'),valid+'\x80'])expect(phases[3].pattern.test(invalid)).toBe(false);
  const position=await browser.execute(()=>{
    const button=document.querySelector('.terminal-dpad button[aria-label="D-pad up"]');
    if(!button)return null;
    const r=button.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
    return {x,y,visible:r.width>0&&r.height>0&&x>24&&y>24&&x+24<innerWidth&&y+24<innerHeight&&button.contains(document.elementFromPoint(x,y))};
  });
  expect(position?.visible).toBe(true);const {x,y}=position!;
  const traceKey=`__ownedDpad_${ssh.nonce}`,pointerId=`owned-dpad-${ssh.nonce}`;
  expect(await browser.execute(key=>{
    if(Object.hasOwn(window,key))return false;
    const pad=document.querySelector('.terminal-dpad');if(!pad)return false;
    const state={down:0,up:0,moves:0,cancel:0,trusted:true,samePointer:true,mouse:true,pointer:undefined as number|undefined,dispose:()=>{}};
    const observe=(event:Event)=>{
      if(!(event instanceof PointerEvent))return;
      state.trusted&&=event.isTrusted;state.mouse&&=event.pointerType==='mouse';
      if(event.type==='pointerdown'){state.down++;state.pointer??=event.pointerId;}
      else if(event.type==='pointerup')state.up++;
      else if(event.type==='pointercancel')state.cancel++;
      else state.moves++;
      if(state.pointer!==undefined)state.samePointer&&=event.pointerId===state.pointer;
    };
    const names=['pointerdown','pointerup','pointermove','pointercancel'];
    for(const name of names)pad.addEventListener(name,observe,{capture:true,passive:true});
    state.dispose=()=>{for(const name of names)pad.removeEventListener(name,observe,true);};
    Object.defineProperty(window,key,{value:state,configurable:true});return true;
  },traceKey)).toBe(true);
  const pointer=()=>browser.action('pointer',{id:pointerId,parameters:{pointerType:'mouse'}});
  let primary:unknown;
  try{
    gui.stage='owned D-pad held native directions';
    for(const [index,phase]of phases.entries()){
      const action=pointer().move({x:x+phase.x,y:y+phase.y,origin:'viewport',duration:0});
      if(index===0)action.down({button:0});
      await action.pause(600).perform(true);
      expect(phase.pattern.test((await bytes()).toString('latin1'))).toBe(true);
    }
    gui.stage='owned D-pad dead-zone and release';
    await pointer().move({x,y,origin:'viewport',duration:0}).pause(240).perform(true);
    const paused=await bytes();expect(phases[3].pattern.test(paused.toString('latin1'))).toBe(true);
    await pointer().pause(240).perform(true);expect(await bytes()).toEqual(paused);
    expect(await browser.execute(key=>{
      const value=(window as unknown as Record<string,{down:number;up:number;trusted:boolean;samePointer:boolean;mouse:boolean}>)[key];
      return !!value&&value.down===1&&value.up===0&&value.trusted&&value.samePointer&&value.mouse;
    },traceKey)).toBe(true);
    await pointer().up({button:0}).pause(240).perform(true);expect(await bytes()).toEqual(paused);
    expect(await browser.execute(key=>{
      const value=(window as unknown as Record<string,{down:number;up:number;moves:number;cancel:number;trusted:boolean;samePointer:boolean;mouse:boolean}>)[key];
      return !!value&&value.down===1&&value.up===1&&value.moves>=4&&value.cancel===0&&value.trusted&&value.samePointer&&value.mouse;
    },traceKey)).toBe(true);
    expect(await gui.appOwner()).toEqual(owner);expect(gui.connections).toBe(0);
    expect(createHash('sha256').update(await readFile(image)).digest('hex')).toBe(imageHash);
  }catch(error){primary=error;throw error;}
  finally{
    const cleanup:unknown[]=[];
    try{await browser.releaseActions();}catch(error){cleanup.push(error);}
    try{await browser.execute(key=>{const owner=window as unknown as Record<string,{dispose():void}>;owner[key]?.dispose();delete owner[key];},traceKey);}catch(error){cleanup.push(error);}
    if(cleanup.length)throw new AggregateError(primary?[primary,...cleanup]:cleanup,'Owned D-pad pointer observation cleanup failed');
  }
  await disconnectOwnedSsh(gui,terminal);
});

it('generates an encrypted identity and logs in with its public key',async()=>{
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const gui=fixture.gui=await NativeGui.start(),passphrase=randomBytes(12).toString('hex');
  const {terminal,owner}=await openOwnedSshWith(gui,ssh,async connect=>{
    await (await connect.$('button=Private key')).click();
    await (await connect.$('summary=Generate or inspect an identity')).click();
    const panel=await connect.$('section[aria-label="SSH key management"]');await panel.waitForDisplayed();
    await (await (await panel.$('label*=Key passphrase')).$('input[type="password"]')).setValue(passphrase);
    await (await panel.$('button=Generate encrypted identity')).click();
    // Generation derives the passphrase key with bcrypt, which is slow in a debug build.
    const publicKey=await panel.$('textarea[readonly]');await publicKey.waitForDisplayed({timeout:60_000});
    const authorized=await publicKey.getValue();expect(authorized).toMatch(/^ssh-ed25519 /);
    gui.stage='owned generated public key clipboard';
    const sentinel=`BEFORE_${ssh.nonce}`;
    await gui.seedClipboard(sentinel);
    await (await panel.$('button=Copy public key')).click();
    await gui.browser!.waitUntil(async()=>await gui.readClipboard()===authorized,{timeout:10_000,timeoutMsg:'Copied public key did not reach the owned X clipboard'});
    await writeFile(join(ssh.directory,'authorized_keys'),authorized+'\n',{mode:0o600});
    await (await panel.$('button=Use for connection')).click();
    expect(await (await (await connect.$('label*=Key passphrase (if encrypted)')).$('input[type="password"]')).getValue()).toBe(passphrase);
    await (await connect.$('button=Connect')).click();
  });
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  await disconnectOwnedSsh(gui,terminal);
});

it('imports an encrypted private key file, shows its OpenSSH fingerprint and logs in as the authorized identity',async()=>{
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const gui=fixture.gui=await NativeGui.start();
  // A test-only passphrase protects a copy of the fixture's disposable user key.
  const keys=join(gui.directory,'identity-import');await mkdir(keys,{mode:0o700});
  const keyFile=join(keys,'id_ed25519'),passphrase=randomBytes(12).toString('hex');
  await copyFile(join(ssh.directory,'user'),keyFile);await chmod(keyFile,0o600);
  await sshCommand('owned identity encryption','ssh-keygen',['-q','-p','-P','','-N',passphrase,'-f',keyFile]);
  const encrypted=await readFile(keyFile,'utf8');
  if(encrypted===ssh.privateKey)throw new Error('Owned identity file was not re-encrypted');
  const authorizedPublic=join(ssh.directory,'user.pub');
  const publicFile=join(keys,'id_ed25519.pub');await copyFile(authorizedPublic,publicFile);
  const authorized=(await readFile(authorizedPublic,'utf8')).trim().split(/\s+/).slice(0,2).join(' ');
  const fingerprint=(await sshCommand('owned identity fingerprint','ssh-keygen',['-l','-E','sha256','-f',authorizedPublic])).trim().split(/\s+/)[1];
  if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))throw new Error('Invalid owned identity fingerprint');
  const {terminal,owner}=await openOwnedSshWith(gui,ssh,async connect=>{
    gui.stage='owned identity file import';
    await (await connect.$('button=Private key')).click();
    const connectionKey=await (await connect.$('label*=Private key (OpenSSH or PEM)')).$('textarea');
    await connectionKey.setValue(await readFile(publicFile,'utf8'));
    await (await connect.$('button=Connect')).click();
    const trust=await gui.browser!.$('[role="dialog"][aria-label="Verify this host"]');
    await trust.waitForDisplayed({timeout:20_000});
    expect(await trust.getText()).toContain(ssh.fingerprint);
    await (await trust.$('button=Trust key and connect')).click();
    const connectionError=await connect.$('.inline-error[role="alert"]');
    await connectionError.waitForDisplayed({timeout:20_000});
    expect(await connectionError.getText()).toContain('This is a public key. Import its corresponding private key instead.');
    await (await connect.$('summary=Generate or inspect an identity')).click();
    const panel=await connect.$('section[aria-label="SSH key management"]');await panel.waitForDisplayed();
    await (await (await panel.$('label*=Identity source')).$('select')).selectByAttribute('value','import');
    await (await (await panel.$('label*=Private key file')).$('input[type="file"]')).addValue(publicFile);
    await (await panel.$('button=Inspect identity')).click();
    await (await panel.$('[role="alert"]')).waitForDisplayed({timeout:20_000});
    expect(await (await panel.$('[role="alert"]')).getText()).toContain('This is a public key. Import its corresponding private key instead.');
    expect(await panel.$('button=Use for connection').isExisting()).toBe(false);
    // WebDriver file upload fills the same input the native picker fills.
    await (await (await panel.$('label*=Private key file')).$('input[type="file"]')).addValue(keyFile);
    await (await panel.$('span=Loaded id_ed25519. Its contents stay in memory.')).waitForDisplayed();
    expect(await panel.$$('textarea')).toHaveLength(0);
    await (await (await panel.$('label*=Key passphrase')).$('input[type="password"]')).setValue(passphrase);
    await (await panel.$('button=Inspect identity')).click();
    gui.stage='owned identity fingerprint';
    await (await panel.$(`code=${fingerprint}`)).waitForDisplayed({timeout:20_000});
    expect((await (await panel.$('textarea[readonly]')).getValue()).trim().split(/\s+/).slice(0,2).join(' ')).toBe(authorized);
    await (await panel.$('button=Use for connection')).click();
    // The identity panel stays open beside the connection form, so select the connection's own private key field.
    expect(await (await (await connect.$('label*=Private key (OpenSSH or PEM)')).$('textarea')).getValue()===encrypted).toBe(true);
    expect(await (await (await connect.$('label*=Key passphrase (if encrypted)')).$('input[type="password"]')).getValue()===passphrase).toBe(true);
    await (await connect.$('button=Connect')).click();
  },true);
  await challengeOwnedSsh(gui,ssh,terminal,owner);
  const catalog=await readFile(join(gui.directory,'config','app.lazysh.client','hosts.json'),'utf8');
  if(catalog.includes('PRIVATE KEY')||catalog.includes(passphrase))throw new Error('Owned host catalog contains imported identity material');
  await disconnectOwnedSsh(gui,terminal);
});

/** Logs in once with "Save credentials" and proves exactly one disposable Secret Service item exists. */
async function savedCredentialSsh() {
  fixture.captureSafe=false;
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const gui=fixture.gui=await NativeGui.startWithDisposableVault();
  await gui.assertDisposableCredential('empty');
  const opened=await openOwnedRememberedSsh(gui,ssh);
  await challengeOwnedSsh(gui,ssh,opened.terminal,opened.owner);
  await gui.assertDisposableCredential('saved');
  return {ssh,gui,...opened};
}

it('saves credentials in a disposable Secret Service and reconnects only after explicit saved-host consent',async()=>{
  const {ssh,gui,browser,terminal,owner}=await savedCredentialSsh();
  let savedHostId:string|undefined;
  const catalogState=async(stored:boolean)=>{
    const path=join(gui.directory,'config','app.lazysh.client','hosts.json');
    if((await stat(path)).size>64*1024)throw new Error('Owned host catalog exceeds its bound');
    const text=await readFile(path,'utf8');let records:unknown;
    try{records=JSON.parse(text);}catch{throw new Error('Owned host catalog is invalid');}
    if(!Array.isArray(records))throw new Error('Owned host catalog is not a list');
    if(text.includes('PRIVATE KEY')||text.includes(JSON.stringify(ssh.privateKey).slice(1,-1))||/"(?:password|privateKey|private_key|passphrase)"\s*:/.test(text))throw new Error('Owned host catalog contains credential material');
    const hosts=records.filter((value:unknown)=>!!value&&typeof value==='object'&&'name' in value&&value.name==='Owned SSH GUI host');
    if(hosts.length!==1)return false;
    const host=hosts[0] as Record<string,unknown>;
    if(typeof host.id!=='string'||(savedHostId!==undefined&&host.id!==savedHostId))return false;
    savedHostId=host.id;
    return (stored?host.credentialsStored===true:host.credentialsStored===undefined||host.credentialsStored===false)&&host.hostname==='127.0.0.1'&&host.port===ssh.port&&host.username===ssh.username&&host.fingerprint===ssh.fingerprint;
  };
  expect(await catalogState(true)).toBe(true);
  await disconnectOwnedSsh(gui,terminal);
  gui.stage='owned saved-credential dialog';
  const reopen=async()=>{
    await (await browser.$('button[aria-label="Connect to Owned SSH GUI host"]')).click();
    const dialog=await browser.$('[role="dialog"][aria-label="Connect to Owned SSH GUI host"]');await dialog.waitForDisplayed();return dialog;
  };
  const dialog=await reopen();
  const saved=await (await dialog.$('label*=Use saved credentials')).$('input[type="checkbox"]');await saved.waitForExist();
  expect(await saved.isSelected()).toBe(true);
  expect(await dialog.$$('textarea,input[type="password"]')).toHaveLength(0);
  await (await dialog.$('button=Private key')).click();
  expect(await (await dialog.$('textarea')).getValue()==='').toBe(true);
  expect(await (await (await dialog.$('label*=Key passphrase (if encrypted)')).$('input[type="password"]')).getValue()==='').toBe(true);
  expect(await (await (await dialog.$('label*=Save credentials on this device')).$('input')).isSelected()).toBe(false);
  const savedAgain=await (await dialog.$('label*=Use saved credentials')).$('input[type="checkbox"]');
  await savedAgain.click();expect(await savedAgain.isSelected()).toBe(true);
  expect(await dialog.$$('textarea,input[type="password"]')).toHaveLength(0);
  let activeTerminal=false;
  for(const canvas of await browser.$$('.terminal-canvas .xterm-screen'))activeTerminal ||= await canvas.isDisplayed();
  expect(activeTerminal).toBe(false);
  await (await dialog.$('button=Connect')).click();
  const second=await browser.$('.terminal-canvas .xterm-screen');await second.waitForDisplayed({timeout:20_000});
  await challengeOwnedSsh(gui,ssh,second,owner,'AFTER_SAVED_RECONNECT');
  await gui.assertDisposableCredential('unchanged');
  await disconnectOwnedSsh(gui,second);
  gui.stage='owned saved-credential explicit forget';
  const forgotten=await reopen();
  await (await forgotten.$('button=Forget saved credentials')).waitForDisplayed();
  await (await forgotten.$('button=Forget saved credentials')).click();
  await (await forgotten.$('label*=Use saved credentials')).waitForExist({reverse:true});
  await gui.assertDisposableCredential('empty');
  expect(await catalogState(false)).toBe(true);
  await (await forgotten.$('button=Private key')).click();
  expect(await (await forgotten.$('textarea')).getValue()==='').toBe(true);
  expect(await (await (await forgotten.$('label*=Key passphrase (if encrypted)')).$('input[type="password"]')).getValue()==='').toBe(true);
  await (await forgotten.$('button=Cancel')).click();await forgotten.waitForDisplayed({reverse:true});
  expect(await gui.appOwner()).toEqual(owner);expect(gui.connections).toBe(0);
});

it('deleting a host that holds saved credentials removes its Secret Service item with its catalog record',async()=>{
  const {gui,browser,terminal}=await savedCredentialSsh();
  await disconnectOwnedSsh(gui,terminal);
  gui.stage='owned saved-credential host deletion';
  const connect=await browser.$('button[aria-label="Connect to Owned SSH GUI host"]');
  // Row actions appear on hover or focus; hovering is the pointer path to them.
  await connect.moveTo();
  const remove=await browser.$('button[aria-label="Delete Owned SSH GUI host"]');
  await remove.waitForEnabled({timeout:20_000});await remove.click();
  const confirm=await browser.$('[role="dialog"][aria-label="Delete host"]');await confirm.waitForDisplayed();
  await (await confirm.$('button.danger-button')).click();
  await connect.waitForExist({reverse:true});
  await gui.assertDisposableCredential('empty');
  const catalog=JSON.parse(await readFile(join(gui.directory,'config','app.lazysh.client','hosts.json'),'utf8')) as {name?:unknown}[];
  expect(catalog.some(host=>host.name==='Owned SSH GUI host')).toBe(false);
});

it.skipIf(!process.env.LAZYSH_TEST_HERDR_STOCK)('sends confirmed Chat input to an explicitly selected stock Herdr pane without moving focus',async()=>{
  fixture.captureSafe=false;
  const stock=process.env.LAZYSH_TEST_HERDR_STOCK;
  if(!stock)throw new Error('Explicit pinned stock Herdr binary required');
  const herdr=fixture.ssh=await HerdrFixture.start({...herdrTools(),herdrBinary:stock},undefined,true,true);
  const metadata=herdr.metadata();
  if(!('navigation' in metadata))throw new Error('Owned navigation topology required');
  const {navigation}=metadata;
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal,owner}=await openOwnedSsh(gui,herdr.ssh,'ssh',undefined,{kind:'herdr',name:herdr.name});
  await workspaceAction(gui,'Transcript');
  await (await browser.$('input[placeholder="Absolute host path to session.jsonl"]')).setValue(herdr.transcript);
  await (await browser.$('button=Open transcript')).click();
  await browser.waitUntil(async()=>(await (await browser.$('.chat-messages')).getText()).includes(herdr.record),{timeout:20_000});
  const draft=await browser.$('form.chat-composer textarea'),text='owned stock pane input';
  await draft.setValue(text);
  await (await browser.$('button=Choose terminal destination')).click();
  const choose=await browser.$('button=Choose a named Herdr pane instead');await choose.waitForDisplayed({timeout:20_000});await choose.click();
  const label=await browser.$(`//fieldset[contains(@class,'chat-pane-choice')]//label[contains(.,'${navigation.source.paneId}')]`);await label.waitForDisplayed({timeout:20_000});
  await (await label.$('input[type="radio"]')).click();
  await (await browser.$('button=Review this pane')).click();
  const confirm=await browser.$('button=Confirm this pane');await confirm.waitForDisplayed({timeout:20_000});
  expect(await (await browser.$('section[aria-label="Terminal input"]')).getText()).toContain(navigation.source.paneId);
  await herdr.expectNavigationBytes();await confirm.click();
  const send=await browser.$('button=Send to pane');await send.waitForDisplayed({timeout:20_000});
  await herdr.run(['tab','focus',navigation.shell.tabId]);
  const focused=JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.focused_pane_id;
  expect(focused).toBe(navigation.shell.paneId);
  await send.click();await browser.waitUntil(async()=>await draft.getValue()==='',{timeout:20_000});
  await (await browser.$('button=Send Escape to pane')).click();
  const delivered=Buffer.from(text+'\r\x1b');
  await herdr.expectNavigationBytes(delivered);
  expect(JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.focused_pane_id).toBe(focused);
  gui.stage='owned stock RPC replacement with a confirmed draft';
  const retained='this draft must not reach a different server';
  await draft.setValue(retained);
  await herdr.withReplacementSocket(async()=>{
    await send.click();
    const retired=await browser.$('section[aria-label="Terminal input"] p[role="alert"]');
    await retired.waitForDisplayed({timeout:20_000});
    expect(await retired.getText()).toContain('ended or was replaced');
    expect(await draft.getValue()).toBe(retained);
    expect(await send.isExisting()).toBe(false);
    await herdr.expectNavigationBytes(delivered);
  });
  expect(await gui.appOwner()).toEqual(owner);
  await disconnectOwnedSsh(gui,terminal,`Owned SSH GUI host / ${herdr.name}`);
});

const managedMoshBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
it.each(managedMoshBinary?['system','managed'] as const:['system'] as const)('%s: enters the saved Herdr default through Mosh in the actual GUI and queues only confirmed input to its original receiver',async backend=>{
  const {herdr,gui,browser,terminal,owner}=await openOwnedHerdrMosh(backend==='managed'?managedMoshBinary:undefined);
  expect(await (await browser.$('.workspace-footer')).getText()).toContain('Mosh');
  expect(await browser.$$('[role="tab"]')).toHaveLength(1);
  expect(await terminal.getText()).not.toMatch(/MOSH CONNECT |LAZYSH_ATTACH_|LAZYSH-GUARD-1:/);
  fixture.captureSafe=true;
  gui.stage='owned Mosh Herdr transcript';
  await workspaceAction(gui,'Transcript');
  await (await browser.$('input[placeholder="Absolute host path to session.jsonl"]')).setValue(herdr.transcript);
  await (await browser.$('button=Open transcript')).click();
  const messages=await browser.$('.chat-messages');
  await browser.waitUntil(async()=>(await messages.getText()).includes(herdr.record),{timeout:20_000});
  // WebKit Send Keys treats raw TAB as navigation; paste literal control characters on the owned display.
  const draft='form.chat-composer textarea';
  const clipboardKey=`__lazyshOwnedDraftClipboard_${herdr.ssh.nonce}`;
  expect(await browser.execute(({selector,text,key})=>{
    const target=document.querySelector(selector);
    if(!(target instanceof HTMLTextAreaElement)||Object.hasOwn(window,key))return false;
    const state={phase:'waiting',dispose:()=>target.removeEventListener('click',copy)};
    const copy=()=>{
      if(!navigator.clipboard?.writeText){state.phase='unavailable';return;}
      try {void navigator.clipboard.writeText(text).then(()=>{state.phase='ready';},()=>{state.phase='unavailable';});}
      catch {state.phase='unavailable';}
    };
    Object.defineProperty(window,key,{value:state,configurable:true});
    target.addEventListener('click',copy,{once:true});return true;
  },{selector:draft,text:herdr.draft,key:clipboardKey})).toBe(true);
  let clipboardFailed=false;
  try {
    await (await browser.$(draft)).click();
    await browser.waitUntil(async()=>await browser.execute(key=>(window as unknown as Record<string,{phase:string}>)[key]?.phase,clipboardKey)==='ready',
      {timeout:3000,timeoutMsg:'Owned private clipboard write was not confirmed'});
    await browser.keys(['Control','v']);
  } catch(error) {
    clipboardFailed=true;throw error;
  } finally {
    try {
      await browser.execute(key=>{
        const owner=window as unknown as Record<string,{dispose:()=>void}>;
        owner[key]?.dispose();delete owner[key];
      },clipboardKey);
    } catch(error) {if(clipboardFailed)console.error('Owned draft clipboard cleanup also failed');else throw error;}
  }
  expect(await (await browser.$(draft)).getValue()).toBe(herdr.draft);
  await herdr.expectBytes(Buffer.alloc(0));
  gui.stage='owned Mosh Herdr explicit confirmation';
  await (await browser.$('button=Choose terminal destination')).click();
  const confirm=await browser.$('button=Confirm this destination');await confirm.waitForDisplayed();
  await confirm.click();
  const send=await browser.$('button=Send to terminal');await send.waitForDisplayed();
  await herdr.expectBytes(Buffer.alloc(0));
  await send.click();
  await browser.waitUntil(async()=>await (await browser.$(draft)).getValue()==='',{timeout:20_000});
  const stop=await browser.$('button=Request stop');await stop.click();
  await herdr.expectBytes(Buffer.from(herdr.draft+'\r\x1b'));
  expect(await gui.appOwner()).toEqual(owner);expect(gui.connections).toBe(0);
  expect(await readFile(join(herdr.ssh.directory,'mosh-bootstraps'),'utf8')).toBe('bootstrap\n');
  await disconnectOwnedSsh(gui,terminal,`Owned SSH GUI host / ${herdr.name}`);
});

it('recovers host tools and refreshes Herdr without replacing the owned Mosh terminal',async()=>{
  const herdr=await ownedMoshHerdr();
  const relay=await OwnedSshRelay.start(herdr.ssh.port);
  const gui=fixture.gui=await NativeGui.startWithDisposableVault();
  try {
    const {browser,terminal,owner}=await openOwnedRememberedMosh(gui,herdr.ssh,{kind:'herdr',name:herdr.name},relay.port);
    await gui.assertDisposableCredential('saved');fixture.captureSafe=true;
    const tab=await browser.$('[role="tab"][aria-selected="true"]');
    const workspaces=await (await browser.$('.workspace-navigation-modes')).$('button=Workspaces');
    await workspaces.click();
    const navigation=await browser.$('.herdr-navigation');
    await (await navigation.$('.herdr-navigation-tree')).waitForDisplayed({timeout:20_000});
    gui.stage='owned Mosh host-tools route cut';relay.block();
    await browser.waitUntil(async()=>relay.refused>0,{timeout:45_000,interval:250,timeoutMsg:'No host-tools recovery reached the blocked route'});
    await browser.waitUntil(async()=>(await navigation.getText()).includes('unavailable'),{timeout:25_000,interval:250,timeoutMsg:'Herdr did not report its closed control connection'});
    expect(await browser.execute(original=>original.isConnected,terminal)).toBe(true);
    expect(await (await browser.$('[role="tab"][aria-selected="true"]')).elementId).toBe(tab.elementId);
    gui.stage='owned Mosh host-tools recovery';relay.unblock();
    await (await navigation.$('.herdr-navigation-tree')).waitForDisplayed({timeout:75_000,timeoutMsg:'Herdr did not refresh after recovery'});
    expect(await browser.execute(original=>original.isConnected,terminal)).toBe(true);
    expect(await (await browser.$('[role="tab"][aria-selected="true"]')).elementId).toBe(tab.elementId);
    expect(await readFile(join(herdr.ssh.directory,'mosh-bootstraps'),'utf8')).toBe('bootstrap\n');
    expect(await gui.appOwner()).toEqual(owner);
    await gui.assertDisposableCredential('unchanged');
    expect(await (await browser.$('[role="dialog"][aria-label*="Reconnect"]')).isExisting()).toBe(false);
  } finally {await relay.stop();}
},240_000);

it('keeps real app sessions first in Workspaces and returns to the same owned terminals without reconnecting or typing',async()=>{
  fixture.captureSafe=false;
  const primary=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true});
  const binary=process.env.LAZYSH_NATIVE_MOSH_SERVER;
  if(!binary)throw new Error('Explicit pinned Mosh binary required');
  const herdr=await HerdrFixture.start(herdrTools(),binary);
  fixture.ssh={stop:async()=>{
    const outcomes=await Promise.allSettled([herdr.stop(),primary.stop()]);
    const failures=outcomes.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
    if(failures.length)throw new AggregateError(failures,'Owned Workspaces hosts cleanup failed');
  }};
  const gui=fixture.gui=await NativeGui.start();
  const first=await openOwnedSsh(gui,primary);
  await challengeOwnedSsh(gui,primary,first.terminal,first.owner);
  const second=await openOwnedSsh(gui,herdr.ssh,'mosh',undefined,{kind:'herdr',name:herdr.name},'Owned SSH GUI second host');
  const browser=gui.browser!;
  const originalSockets=async()=>{
    const table=await socketOwners.socketInventory();
    const ports=[primary.port,herdr.ssh.port].map(port=>`0100007F:${port.toString(16).toUpperCase().padStart(4,'0')}`);
    const rows=table.split('\n').slice(1).map(row=>row.trim().split(/\s+/)).filter(fields=>ports.includes(fields[1])&&fields[3]==='01');
    if(rows.length!==2||ports.some(port=>rows.filter(fields=>fields[1]===port).length!==1)
      ||rows.some(fields=>!/^0100007F:[0-9A-F]{4}$/.test(fields[2])||!/^[1-9][0-9]*$/.test(fields[9])))throw new Error('Owned Workspaces SSH socket admission failed');
    return JSON.stringify(rows.map(fields=>[fields[1],fields[2],fields[9]]).sort());
  };
  const sockets=await originalSockets();
  const modes=await browser.$('.workspace-navigation-modes');
  const workspaces=await modes.$('button=Workspaces');
  gui.stage='owned real Workspaces hierarchy';
  await workspaces.click();
  const sessions=await browser.$('.workspace-live-sessions');
  const live=await browser.$('.herdr-navigation');
  const setup=await live.$('.herdr-server-setup');
  await (await live.$('.herdr-navigation-tree')).waitForDisplayed({timeout:20_000});
  const rows=await sessions.$$('button');expect(rows).toHaveLength(2);
  expect(await rows[1].getAttribute('aria-current')).toBe('location');
  expect(await browser.execute((app,spaces)=>!!(app.compareDocumentPosition(spaces)&Node.DOCUMENT_POSITION_FOLLOWING),sessions,live)).toBe(true);
  expect((await sessions.getLocation('y'))<(await live.getLocation('y'))).toBe(true);
  const focused=async(element:typeof workspaces)=>browser.execute(target=>document.activeElement===target,element);
  await browser.keys('\uE004');expect(await focused(await modes.$('button[aria-label="Agents navigation"]'))).toBe(true);
  await browser.keys('\uE004');expect(await focused(rows[0])).toBe(true);
  await browser.keys('\uE004');expect(await focused(rows[1])).toBe(true);
  await browser.keys('\uE004');expect(await focused(await live.$('button[aria-label="Herdr server"]'))).toBe(true);
  const focusInfo=await live.$('summary[aria-label="Changes focus for other connections."]');
  await browser.keys('\uE004');expect(await focused(focusInfo)).toBe(true);
  await browser.keys('\uE004');expect(await focused(await live.$('button[title="Refresh Herdr tree"]'))).toBe(true);
  expect(await setup.isDisplayed()).toBe(false);
  const server=await setup.$('select');expect(await server.isDisplayed()).toBe(false);
  const warning='Shared focus changes focus for other connections to this server.';
  await focusInfo.click();
  const warnings=await live.$$(`p=${warning}`);expect(warnings).toHaveLength(1);
  expect(await warnings[0].isDisplayed()).toBe(true);
  expect(await warnings[0].getText()).toBe(warning);
  await (await live.$('button[aria-label="Herdr server"]')).click();
  expect(await server.isDisplayed()).toBe(true);expect(await server.getValue()).toBe(herdr.name);
  expect(await (await setup.$(`button=Attach Herdr ${herdr.name}`)).isDisplayed()).toBe(true);
  expect(await live.$$(`p=${warning}`)).toHaveLength(1);
  await (await live.$('button[title="Back"]')).click();
  await herdr.expectBytes(Buffer.alloc(0));expect(await originalSockets()===sockets).toBe(true);
  gui.stage='owned Workspaces switches original app sessions';
  await rows[0].click();await first.terminal.waitForDisplayed();
  expect(await browser.execute(original=>original.isConnected,second.terminal)).toBe(true);
  expect(await browser.execute((original,current)=>original===current,first.terminal,await browser.$('.terminal-canvas[aria-label="Terminal for Owned SSH GUI host"] .xterm-screen'))).toBe(true);
  await workspaces.click();
  const firstRows=await (await browser.$('.workspace-live-sessions')).$$('button');
  expect(await firstRows[0].getAttribute('aria-current')).toBe('location');
  await firstRows[1].click();await second.terminal.waitForDisplayed();
  expect(await browser.execute((original,current)=>original===current,second.terminal,await browser.$(`.terminal-canvas[aria-label=${JSON.stringify(`Terminal for Owned SSH GUI second host / ${herdr.name}`)}] .xterm-screen`))).toBe(true);
  await workspaces.click();
  await (await browser.$('.workspace-destination-heading button[aria-label="Return to terminal"]')).click();
  expect(await second.terminal.isDisplayed()).toBe(true);
  await workspaces.click();
  await (await (await browser.$('.workspace-live-sessions')).$$('button'))[0].click();
  await first.terminal.waitForDisplayed();
  gui.stage='owned Workspaces contextual Return';
  await workspaceAction(gui,'Transcript');
  await (await browser.$('.context-navigation button[aria-label="Return to terminal"]')).click();
  await first.terminal.waitForDisplayed();
  await challengeOwnedSsh(gui,primary,first.terminal,first.owner,'AFTER_WORKSPACES');
  expect(await originalSockets()===sockets).toBe(true);
  expect(await browser.$$('[role="tab"]')).toHaveLength(2);
  expect(await gui.appOwner()).toEqual(first.owner);expect(gui.connections).toBe(0);
  await herdr.expectBytes(Buffer.alloc(0));
  await disconnectOwnedSsh(gui,first.terminal);
  await second.terminal.waitForDisplayed();
  await disconnectOwnedSsh(gui,second.terminal,`Owned SSH GUI second host / ${herdr.name}`);
});

it('shows the real Herdr agent states and a current marker that follows the real server focus in the actual GUI',async()=>{
  const {herdr,gui,browser,terminal,owner}=await openOwnedHerdrMosh();
  const {agent,history}=herdr.targets;
  const snapshot=async()=>JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot;
  const label=(rows:Record<string,unknown>[],key:string,id:string)=>rows.find(row=>row[key]===id)!.label as string;
  const modes=await browser.$('.workspace-navigation-modes');
  const open=async(mode:'agents'|'workspaces')=>{
    await (await modes.$(`button[data-workspace-mode="${mode}"]`)).click();
    const panel=await browser.$(`.herdr-navigation[data-mode="${mode==='agents'?'agents':'spaces'}"]:not([hidden])`);
    await panel.waitForDisplayed({timeout:20_000});
    return panel;
  };
  gui.stage='owned live Herdr agent state';
  const agents=await open('agents');
  const shown=()=>browser.execute(()=>Array.from(document.querySelectorAll('.herdr-navigation[data-mode="agents"]:not([hidden]) .herdr-navigation-row'))
    .map(row=>[row.getAttribute('data-agent-status'),row.querySelector('strong')?.textContent,row.querySelector('.row-tag-status')?.textContent]));
  // A refresh is a read; repeating it until the server's report arrives cannot change the outcome.
  const showing=(status:string,text:string)=>browser.waitUntil(async()=>{
    const refresh=await agents.$('button[title="Refresh Herdr tree"]');
    if(await refresh.isEnabled())await refresh.click();
    return JSON.stringify(await shown())===JSON.stringify([[status,'codex',text]]);
  },{timeout:30_000,interval:1000,timeoutMsg:`Herdr Agents did not show ${text}`});
  await showing('unknown','Unknown status');
  for(const [state,text] of [['working','Working'],['blocked','Needs attention']] as const) {
    await herdr.reportAgentState(agent.paneId,state);
    await showing(state,text);
  }
  gui.stage='owned live Herdr current marker';
  const before=await snapshot();
  const workspace=label(before.workspaces,'workspace_id',agent.workspaceId),agentTab=label(before.tabs,'tab_id',agent.tabId);
  const spaces=await open('workspaces');
  const current=()=>browser.execute(()=>Array.from(document.querySelectorAll('.herdr-navigation[data-mode="spaces"]:not([hidden]) .herdr-navigation-row[data-current="true"]'))
    .map(row=>row.querySelector('strong')?.textContent?.trim()));
  const marked=(expected:string[])=>browser.waitUntil(async()=>JSON.stringify(await current())===JSON.stringify(expected),
    {timeout:30_000,interval:500,timeoutMsg:`Herdr Spaces did not mark ${expected.join(' / ')} current`});
  await marked([workspace,agentTab,'codex']);
  expect(before.focused_pane_id).toBe(agent.paneId);
  // Choosing rows asks the real server to move focus; the marker must follow what the server reports, not the click.
  const choose=async(strong:string)=>(await spaces.$(`.//button[contains(@class,"herdr-navigation-row")][.//strong[normalize-space(.)=${JSON.stringify(strong)}]]`)).click();
  const focus=(pane:string,tab:string)=>waitForHerdrFocus(browser,snapshot,pane,tab);
  await choose(history.paneId);
  await focus(history.paneId,history.tabId);
  await open('workspaces');
  await marked([workspace,'OWNED_SCROLL',history.paneId]);
  await choose(agentTab);
  await focus(agent.paneId,agent.tabId);
  await open('workspaces');
  await marked([workspace,agentTab,'codex']);
  await finishOwnedHerdr(gui,browser,terminal,owner,herdr);
});

it.each(['client','server'] as const)('keeps the owned Mosh UDP daemon alive after %s-attributed SSH closure and retires the entire namespace',async attribution=>{
  const ssh=await ownedMoshFixture();
  const relay=await OwnedSshRelay.start(ssh.port),relayPort=relay.port;
  let root:OwnedPid|undefined;
  let control:Awaited<ReturnType<typeof ssh.client>>|undefined;
  let observer:Awaited<ReturnType<typeof ssh.client>>|undefined;
  let members:OwnedPid[]=[];
  let udpPort:number|undefined;
  const udp=async()=> (await readFile('/proc/net/udp','utf8')).split('\n').some(row=>row.trim().split(/\s+/)[1]===`0100007F:${udpPort?.toString(16).toUpperCase().padStart(4,'0')}`);
  try {
    root=await ssh.daemon.liveIdentity();expect(root).toBeDefined();
    const bootstrap=await ssh.client(true,'mosh-server new -i 127.0.0.1 -- /bin/sh -c "sleep 90"',relayPort);
    const output=await bootstrap.finish('owned Mosh bootstrap',5000);
    const port=udpPort=Number(output.match(/MOSH CONNECT (\d+) [A-Za-z0-9+/=]+/)?.[1]);
    expect(port).toBeGreaterThan(0);expect(port).toBeLessThanOrEqual(65535);
    // The SSH exec has exited; the namespace must retain its daemon independently.
    expect(await udp()).toBe(true);
    members=await descendants(root!);
    const row=(await readFile('/proc/net/udp','utf8')).split('\n').map(line=>line.trim().split(/\s+/)).find(fields=>fields[1]===`0100007F:${port.toString(16).toUpperCase().padStart(4,'0')}`);
    const daemons=[];
    for(const member of members)if((await readlink(`/proc/${member.pid}/exe`).catch(()=>''))===`${ssh.directory}/bin/mosh-server`) {
      const files=await readdir(`/proc/${member.pid}/fd`).catch(()=>[]);expect(files.length).toBeLessThanOrEqual(256);
      for(const file of files)if(await readlink(`/proc/${member.pid}/fd/${file}`).catch(()=>'')===`socket:[${row?.[9]}]`){daemons.push(member);break;}
    }
    expect(daemons).toHaveLength(1);
    expect(await readlink(`/proc/${daemons[0].pid}/ns/pid`)).not.toBe(await readlink('/proc/self/ns/pid'));
    control=await ssh.client(true,undefined,relayPort);
    observer=await ssh.client(true,undefined,relayPort);
    try {
      await vi.waitFor(()=>{expect(control!.stdout).toContain(ssh.prompt);expect(observer!.stdout).toContain(ssh.prompt);expect(relay.active).toBe(2);},{timeout:3000,interval:10});
    } catch(primary) {
      try{await reportOwnedSshPromptFailure(ssh,control,observer,relay.active);}catch{/* Preserve primary if sampling arguments are unavailable. */}
      throw primary;
    }
    const controlOwner=await control.liveIdentity();expect(controlOwner).toBeDefined();
    await expect(relay.closeOwned({...controlOwner!,start:'stale'})).rejects.toThrow('identity retired');
    expect(relay.active).toBe(2);
    if(attribution==='server') {
      await expect(relay.closeOwnedServer({...root!,start:'stale'})).rejects.toThrow('identity retired');
      await expect(relay.closeOwnedServer(root!)).rejects.toThrow('Exactly one live owned SSH server stream required');
      expect(relay.active).toBe(2);
      observer.child.stdin!.end(`${ssh.challenge}\nexit\n`);
      expect(await observer.finish('ambiguous SSH observer retires explicitly',3000)).toContain(ssh.expected);observer=undefined;
      await vi.waitFor(()=>expect(relay.active).toBe(1),{timeout:1000,interval:10});
      await expect(relay.closeOwnedServer(controlOwner!)).rejects.toThrow('Exactly one live owned SSH server stream required');
      const attribute=socketOwners.acceptedConnectionOwner;let checks=0,arrived=false;
      const recheck=vi.spyOn(socketOwners,'acceptedConnectionOwner').mockImplementation(async(...args)=>{
        const result=await attribute(...args);
        if(++checks===2) {
          observer=await ssh.client(true,undefined,relayPort);
          await vi.waitFor(()=>{expect(observer!.stdout).toContain(ssh.prompt);expect(relay.active).toBe(2);},{timeout:3000,interval:10});
          arrived=true;console.info('Owned second SSH stream arrived during selected-server recheck');
        }
        return result;
      });
      try {await expect(relay.closeOwnedServer(root!)).rejects.toThrow('Owned SSH server stream retired');}
      finally {recheck.mockRestore();}
      expect(arrived).toBe(true);expect(checks).toBe(2);expect(relay.active).toBe(2);
      expect(await control.liveIdentity()).toEqual(controlOwner);
      observer!.child.stdin!.end(`${ssh.challenge}\nexit\n`);
      expect(await observer!.finish('racing SSH observer retires explicitly',3000)).toContain(ssh.expected);observer=undefined;
      await vi.waitFor(()=>expect(relay.active).toBe(1),{timeout:1000,interval:10});
      await relay.closeOwnedServer(root!);
    } else await relay.closeOwned(controlOwner!);
    await expect(control.finish('selected SSH closure',3000)).rejects.toThrow('Owned fixture failed: selected SSH closure');control=undefined;
    expect(relay.active).toBe(attribution==='server'?0:1);expect(await listening(relayPort)).toBe(true);expect(await listening(ssh.port)).toBe(true);
    expect(await udp()).toBe(true);expect((await identity(daemons[0].pid))?.start).toBe(daemons[0].start);
    if(observer) {
      observer.child.stdin!.end(`${ssh.challenge}\nexit\n`);
      expect(await observer.finish('unselected SSH stream remains usable',3000)).toContain(ssh.expected);observer=undefined;
    }
    const fresh=await ssh.client(true,'printf RECOVERED',relayPort);
    expect(await fresh.finish('fresh owned SSH connection after closure',3000)).toBe('RECOVERED');
    expect(await udp()).toBe(true);
    members=await descendants(root!);
    console.info(`Owned Mosh lifecycle: ${attribution}-attributed SSH pair retired; fresh SSH usable; UDP daemon retained`);
  } finally {
    const failures:unknown[]=[];
    for(const step of [()=>control?.stop(),()=>observer?.stop(),()=>relay.stop(),()=>ssh.stop()])try{await step();}catch(error){failures.push(error);}
    for(const member of [...(root?[root]:[]),...members])try{expect((await identity(member.pid))?.start).not.toBe(member.start);}catch(error){failures.push(error);}
    try{expect(await listening(relayPort)).toBe(false);expect(await listening(ssh.port)).toBe(false);if(udpPort)expect(await udp()).toBe(false);await expect(stat(ssh.directory)).rejects.toMatchObject({code:'ENOENT'});}catch(error){failures.push(error);}
    if(failures.length)throw new AggregateError(failures,'Owned Mosh lifecycle cleanup failed');
    console.info('Owned Mosh cleanup: namespace identities retired; TCP/UDP listeners absent; private directory removed');
  }
},90_000);

it('manually reconnects attachment uploads in the same live Mosh terminal and never overwrites its remote file',async()=>{
  fixture.captureSafe=false;
  const ssh=await ownedMoshFixture();
  const relay=await OwnedSshRelay.start(ssh.port),relayPort=relay.port;
  let members:OwnedPid[]=[],root:OwnedPid|undefined;
  try {
    root=await ssh.daemon.liveIdentity();expect(root).toBeDefined();
    const gui=fixture.gui=await NativeGui.start();
    const {browser,terminal,owner}=await openOwnedSsh(gui,ssh,'mosh',relayPort);
    fixture.captureSafe=true;
    await challengeOwnedSsh(gui,ssh,terminal,owner);
    expect(await (await browser.$('.workspace-footer')).getText()).toContain('Mosh');
    const tab=await browser.$('[role="tab"][aria-selected="true"]'),tabId=tab.elementId,terminalId=terminal.elementId;
    gui.stage='owned Mosh SSH-only closure';
    const app=await identity(owner.pid);expect(app?.start).toBe(owner.start);
    await relay.closeOwned(app!);
    expect(await listening(relayPort)).toBe(true);expect(await listening(ssh.port)).toBe(true);
    await challengeOwnedSsh(gui,ssh,terminal,owner,'AFTER_CLOSURE');
    gui.stage='owned Mosh image selection and closed upload';
    await workspaceAction(gui,'Attach');
    const panel=await browser.$('.attachment-panel');await panel.waitForDisplayed();
    // Reuse the repository's authored JPEG; trailing padding models screenshot-sized bytes.
    const artwork=await readFile(new URL('../e2e/fixtures/recorded-images/regions-progressive.jpg',import.meta.url));
    const image=Buffer.alloc(462_702);artwork.copy(image);
    const name=`owned-recovery-${ssh.nonce}.jpg`,source=join(gui.directory,name),remote=join(ssh.directory,name);
    await writeFile(source,image,{mode:0o600,flag:'wx'});
    await (await panel.$('input[aria-label="Choose attachment"]')).setValue(source);
    const destination=await (await panel.$('label*=Destination path')).$('input');
    // The default is a private /tmp file; this recovery case pins an explicit host-directory path.
    await destination.waitForDisplayed({timeout:5000});expect(await destination.getValue()).toBe('');
    await destination.setValue(`./${name}`);
    await browser.waitUntil(async()=>(await destination.getValue())===`./${name}`,{timeout:5000});
    await (await panel.$('button=Upload attachment')).click();
    const alert=await panel.$('[role="alert"]');await alert.waitForDisplayed({timeout:5000});
    expect(await alert.getText()).toContain('SSH file-transfer connection is closed');
    await expect(stat(remote)).rejects.toMatchObject({code:'ENOENT'});
    gui.stage='owned Mosh manual upload reauthentication';
    await (await panel.$('button=Reconnect uploads')).click();
    const reconnect=await browser.$('[role="dialog"][aria-label="Reconnect uploads to Owned SSH GUI host"]');await reconnect.waitForDisplayed();
    expect(await (await reconnect.$('select')).isExisting()).toBe(false);
    expect(await (await reconnect.$('input[type="password"]')).getValue()).toBe('');
    fixture.captureSafe=false;
    await enterOwnedKey(gui,ssh,reconnect,true);
    await reconnect.waitForDisplayed({reverse:true,timeout:15_000});fixture.captureSafe=true;
    expect(await (await panel.$('[role="status"]')).getText()).toBe('Uploads reconnected. Select Upload attachment to retry.');
    await expect(stat(remote)).rejects.toMatchObject({code:'ENOENT'});
    gui.stage='owned Mosh separate explicit upload';
    await (await panel.$('button=Upload attachment')).click();
    await browser.waitUntil(async()=>(await (await panel.$('[role="status"]')).getText()).startsWith('Uploaded to this host.'),{timeout:10_000});
    const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
    expect(await readFile(remote)).toEqual(image);expect(hash(await readFile(remote))).toBe(hash(image));
    const uploaded=await stat(remote);
    gui.stage='owned Mosh repeated explicit upload conflict';
    // A completed upload collapses the selected file behind its summary; reopen it as a user would.
    const selectedFile=await panel.$('details.attachment-selected');
    expect(await selectedFile.getAttribute('open')).toBeNull();
    // WebdriverIO treats a selector ending in an image extension as an image file, so select the
    // section's own summary (not the nested options summary) and check its text instead.
    const summary=await panel.$('details.attachment-selected > summary');
    expect(await summary.getText()).toContain(name);
    await summary.click();
    const repeat=await selectedFile.$('button=Upload attachment');await repeat.waitForClickable({timeout:5000});
    await repeat.click();
    const conflict=await panel.$('[role="alert"]');await conflict.waitForDisplayed({timeout:5000});
    expect(await conflict.getText()).toMatch(/^Failure: /);
    expect(await (await panel.$('button=Reconnect uploads')).isExisting()).toBe(false);
    const retained=await stat(remote);
    expect([retained.ino,retained.size,retained.mtimeMs]).toEqual([uploaded.ino,uploaded.size,uploaded.mtimeMs]);
    expect(hash(await readFile(remote))).toBe(hash(image));
    gui.stage='owned Mosh original terminal after upload recovery';
    await workspaceAction(gui,'Terminal');
    expect((await browser.$('.terminal-canvas .xterm-screen')).elementId).toBe(terminalId);
    expect((await browser.$('[role="tab"][aria-selected="true"]')).elementId).toBe(tabId);
    await challengeOwnedSsh(gui,ssh,terminal,owner,'AFTER_RECOVERY');
    expect(await gui.appOwner()).toEqual(owner);
    await disconnectOwnedSsh(gui,terminal);
    members=await descendants(root!);
    console.info(`Owned Mosh attachment recovery: manual reauthentication then separate upload; bytes=${image.length}; sha256=${hash(image)}; exclusive-create conflict preserved file; original terminal and native identity retained`);
  } catch(error) {
    console.error(`Owned Mosh recovery failure stage: ${fixture.gui?.stage??'fixture startup'}`);
    throw error;
  } finally {
    const failures:unknown[]=[];
    try{if(root)members=await descendants(root);}catch(error){failures.push(error);}
    for(const step of [()=>relay.stop(),()=>fixture.gui?.stop(),()=>ssh.stop()])try{await step();}catch(error){failures.push(error);}
    fixture.gui=undefined;
    for(const member of [...(root?[root]:[]),...members])try{expect((await identity(member.pid))?.start).not.toBe(member.start);}catch(error){failures.push(error);}
    try{expect(await listening(relayPort)).toBe(false);expect(await listening(ssh.port)).toBe(false);}catch(error){failures.push(error);}
    if(failures.length)throw new AggregateError(failures,'Owned Mosh recovery UI cleanup failed');
    console.info('Owned Mosh recovery cleanup: namespace identities retired and SSH listeners absent');
  }
},90_000);
