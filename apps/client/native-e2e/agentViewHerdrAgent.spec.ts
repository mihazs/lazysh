import {expect,it,vi} from 'vitest';
import {writeFile} from 'node:fs/promises';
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

it.skipIf(!managedBinary)('shows native folder trust in an unreported managed Herdr pane',async()=>{
  const herdr=await HerdrFixture.start({...herdrTools(),herdrBinary:managedBinary!});fixture.ssh=herdr;
  const managed=await herdr.installManagedBinary(managedBinary!);
  const {ssh}=herdr,editor=join(ssh.directory,'owned-trust.py');
  const rows=dialogScreen('codex-0.174.0-trust').flatMap(row=>{
    const wrap=row.lastIndexOf(' ',72);
    return row.length>72&&wrap>2?[row.slice(0,wrap),'  '+row.slice(wrap+1)]:[row];
  });
  // Position the captured rows without scrolling a startup title out of the test viewport.
  const drawing='\x1b[?1049h\x1b[2J'+rows.map((row,index)=>`\x1b[${index+1};1H${row}`).join('');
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
