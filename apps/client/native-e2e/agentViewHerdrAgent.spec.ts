import {expect,it,vi} from 'vitest';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {HerdrFixture,herdrTools} from '../../../tests/support/androidHerdr';
import {dialogScreen} from '../src/test/agentDialogScreens';
import {NativeGui} from './fixture';
import {answerLayoutQuestion,openWithFirstPrompt,reportingAgentCases} from './agentViewScenarios';
import {HerdrReportingAgent} from './reportingAgent';
import {expectManagedHerdrClient,openOwnedSsh,ownedSshGui,withUiState} from './sshUi';

const fixture=ownedSshGui();
reportingAgentCases('a reporting agent in a real guarded Herdr pane',()=>HerdrReportingAgent.start(fixture));

const managedBinary=process.env.LAZYSH_TEST_HERDR_MANAGED;
if(managedBinary)reportingAgentCases('a reporting agent in a real managed Herdr pane',()=>HerdrReportingAgent.start(fixture,managedBinary));

it('answers a question once from the Agent view on a real guarded Herdr pane',async()=>{
  const agent=await HerdrReportingAgent.start(fixture,undefined,true);
  const view=await openWithFirstPrompt(agent);
  agent.gui.stage='owned Herdr question from the Agent view';
  await answerLayoutQuestion(agent,view);
},180_000);

function codexTrustScreen(){
  const rows=dialogScreen('codex-0.174.0-trust').flatMap(row=>{
    const wrap=row.lastIndexOf(' ',72);
    return row.length>72&&wrap>2?[row.slice(0,wrap),'  '+row.slice(wrap+1)]:[row];
  });
  // Position the captured rows without scrolling a startup title out of the test viewport.
  return '\x1b[2J'+rows.map((row,index)=>`\x1b[${index+1};1H${row}`).join('');
}

it.skipIf(!managedBinary)('shows native folder trust in an unreported managed Herdr pane',async()=>{
  const herdr=await HerdrFixture.start({...herdrTools(),herdrBinary:managedBinary!});fixture.ssh=herdr;
  const managed=await herdr.installManagedBinary(managedBinary!);
  const {ssh}=herdr,editor=join(ssh.directory,'owned-trust.py');
  const drawing='\x1b[?1049h'+codexTrustScreen();
  await writeFile(editor,`import os, signal, tty\ntty.setraw(0)\ndef draw(*_): os.write(1, ${JSON.stringify(drawing)}.encode())\nsignal.signal(signal.SIGWINCH, draw)\ndraw()\nwhile True: signal.pause()\n`,{flag:'wx',mode:0o600});
  const {root_pane:{pane_id:pane}}=JSON.parse(await herdr.run(['workspace','create','--focus','--label','OWNED_TRUST','--cwd',ssh.directory])).result;
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'herdr',name:herdr.name,backend:'managed'});
  await expectManagedHerdrClient(browser,herdr,managed);
  await herdr.run(['pane','run',pane,`exec bash -c "exec -a codex /usr/bin/python3 '${editor}'"`]);
  await vi.waitFor(async()=>{
    const agents=JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.agents;
    expect(agents).toContainEqual(expect.objectContaining({agent:'codex',pane_id:pane}));
  },{timeout:15_000});
  gui.stage='native folder trust from the guarded fresh screen';
  const views=await browser.$('div[role="group"][aria-label="Session view"]');
  await (await views.$('button[aria-label="Agent"]')).click();
  const view=await browser.$('section.agent-view:not([hidden])');
  const trust=await view.$('button[aria-label="Trust and continue"]');
  await withUiState(gui,()=>trust.waitForDisplayed({timeout:20_000}),async()=>{
    const raw=await herdr.run(['pane','read',pane,'--source','visible','--format','ansi']);
    return {rows:raw.split('\n').filter(Boolean).map(row=>row.slice(0,100)).slice(0,15)};
  });
  expect(await terminal.isDisplayed()).toBe(false);
  expect(await (await view.$('button=Show terminal')).isExisting()).toBe(false);
  await herdr.expectBytes(Buffer.alloc(0));
},120_000);

it.skipIf(!managedBinary)('answers native trust and sends a kept first prompt from a blank managed Herdr launch',async()=>{
  const herdr=await HerdrFixture.start({...herdrTools(),herdrBinary:managedBinary!});fixture.ssh=herdr;
  const managed=await herdr.installManagedBinary(managedBinary!);
  const {ssh}=herdr,folder=join(ssh.directory,'new-owned-work'),editor=join(ssh.directory,'owned-first-draft.py');
  await mkdir(folder);
  // The trust screen, then the idle Codex editor once Enter answers it; every byte it reads is recorded in the launch folder.
  await writeFile(editor,`import os, signal, tty
tty.setraw(0)
trusting=True
def draw(*_):
    screen=${JSON.stringify(codexTrustScreen())}
    if not trusting:
        rule='─'*os.get_terminal_size().columns
        screen='\\x1b[?25h\\x1b[?2004h\\x1b[2J\\x1b[2;1H'+rule+'\\x1b[3;1H› \\x1b[2mAsk Codex to do anything\\x1b[0m\\x1b[4;1H'+rule+'\\x1b[5;1H  gpt-5.4 default · /owned\\x1b[3;3H'
    os.write(1,screen.encode())
signal.signal(signal.SIGWINCH,draw)
with open('received-bytes','ab',buffering=0) as log:
    os.write(1,b'\\x1b[?1049h')
    draw()
    while data:=os.read(0,65536):
        log.write(data)
        if trusting and data==b'\\r':
            trusting=False
            draw()
`,{flag:'wx',mode:0o600});
  await writeFile(join(ssh.directory,'bin/codex'),`#!/bin/bash\nexec -a codex /usr/bin/python3 '${editor}' codex\n`,{flag:'wx',mode:0o700});
  const gui=fixture.gui=await NativeGui.start();
  const {browser,terminal}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'herdr',name:herdr.name,backend:'managed'});
  await expectManagedHerdrClient(browser,herdr,managed);
  const received=()=>readFile(join(folder,'received-bytes')).catch(()=>Buffer.alloc(0));
  const draft='owned initial draft 😀\n'.repeat(4000);
  await withUiState(gui,async()=>{
    gui.stage='review a blank managed launch with a long first prompt';
    const views=await browser.$('div[role="group"][aria-label="Session view"]');
    await (await views.$('button[aria-label="Agent"]')).click();
    const view=await browser.$('section.agent-view:not([hidden])');
    await view.waitForDisplayed({timeout:20_000});
    const tools=await view.$('button[aria-label="Agent view options"]');
    if(await tools.isDisplayed())await tools.click();
    await (await view.$('button=New agent')).click();
    const dialog=await browser.$('[role="dialog"][aria-label="New agent"]');
    await dialog.waitForDisplayed({timeout:20_000});
    const choice=await dialog.$('select:has(option[value="codex"])');
    await choice.waitForDisplayed({timeout:20_000});
    await choice.selectByAttribute('value','codex');
    await (await (await dialog.$('label*=Host folder')).$('input')).setValue(folder);
    const field=await dialog.$('textarea');
    await browser.execute((element:HTMLElement,text:string)=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(element,text);
      element.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}));
    },field,draft);
    await (await dialog.$('button=Review commands')).click();
    const start=await dialog.$('button=Create and start agent');
    await start.waitForDisplayed({timeout:20_000});
    expect((await received()).length).toBe(0);
    await start.click();

    gui.stage='confirm folder trust from the newly launched agent';
    await dialog.waitForDisplayed({reverse:true,timeout:40_000});
    const trust=await view.$('button[aria-label="Trust and continue"]');
    await browser.waitUntil(async()=>await trust.isDisplayed()&&await trust.isEnabled(),{timeout:20_000});
    expect(await terminal.isDisplayed()).toBe(false);
    await trust.click();
    const confirm=await view.$('section[aria-label="Confirm a choice with consequences"]');
    const accept=await confirm.$('button=Yes, choose it');
    await accept.waitForDisplayed();
    expect((await received()).length).toBe(0);
    await accept.click();
    await trust.waitForDisplayed({reverse:true,timeout:20_000});

    gui.stage='send the kept prompt once from the native composer';
    const composer=await view.$('textarea[aria-label="Draft for this terminal"]');
    await composer.waitForDisplayed({timeout:20_000});
    await browser.waitUntil(async()=>await composer.getValue()===draft,{timeout:10_000});
    expect((await received()).toString()).toBe('\r');
    const send=await view.$('button[aria-label="Send to the agent"]');
    await browser.waitUntil(async()=>await send.isDisplayed()&&await send.isEnabled(),{timeout:20_000});
    await send.click();
    const expected=Buffer.from('\r\x1b[200~'+draft+'\x1b[201~\r');
    await browser.waitUntil(async()=>(await received()).length>=expected.length,{timeout:45_000});
    expect((await received()).equals(expected)).toBe(true);
    // The fixture's original receiver pane got nothing.
    await herdr.expectBytes(Buffer.alloc(0));
    expect(await terminal.isDisplayed()).toBe(false);
  },async()=>({bytes:(await received()).length}));
},180_000);
