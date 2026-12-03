import {workspaceControl} from './fixtures/workspaceControl';
import {expect,test,type Locator,type Page} from '@playwright/test';
import {installNativeBridge} from './fixtures/nativeBridge';
import {tmuxChatSource} from '../src/test/tmuxChat';
import {paneBound,paneCandidate,paneOccupant,panePrepared,paneReceipt,paneTree} from '../src/test/herdrPaneInput';
import {english} from '../src/i18n/en';
import {brazilianPortuguese,spanish} from '../src/i18n/translations';
declare global {interface Window {paneFixture:{actions:Record<string,unknown>[];commands:string[];writes:number;prepare:string;input:string}}}
const catalogs={en:english,'pt-BR':brazilianPortuguese,es:spanish} as const;
const first='  first\n\t世界 😀  ',second='second draft 界',third='third draft';
const noOverflow=(node:Locator)=>node.evaluate(element=>element.scrollWidth<=element.clientWidth);
const inputs=(page:Page)=>page.evaluate(()=>window.paneFixture.actions.filter(action=>action.kind==='input').length);

for(const locale of ['en','pt-BR','es'] as const) test(`${locale}: a stock Herdr pane is chosen, reviewed and confirmed before any input, and every retirement keeps the draft`,async({page})=>{
  const text=catalogs[locale];
  await installNativeBridge(page);
  await page.addInitScript(({tree,prepared,bound})=>{
    window.paneFixture={actions:[],commands:[],writes:0,prepare:'ok',input:'ok'};
    window.nativeFixtureInvoke=async(command,args)=>{
      const fixture=window.paneFixture;fixture.commands.push(command);
      if(command==='list_hosts')return [{id:'fixture',name:'Fixture',hostname:'fixture.invalid',username:'owner',port:22}];
      if(command==='local_capability')return {available:false,reason:'Synthetic Herdr pane input browser fixture.'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='has_credentials')return false;
      if(command==='connect')return {sessionId:'control-session'};
      if(command==='multiplexer_tree')return {tmuxAvailable:true,herdrAvailable:true,zellijAvailable:false,tools:[{kind:'herdr',version:'0.9.5',support:'full',missing:[]}],sessions:[{id:'$1',name:'work',windows:[]}]};
      if(command==='multiplexer_sessions')return [{name:'work'}];
      if(command==='herdr_tree')return tree;
      if(command==='attach_multiplexer')return {sessionId:'confirmed-display'};
      if(command==='agent_transcript')return {schemaVersion:1,agent:'claude',view:'record_stream',messages:[],nextOffset:0,hasMore:false};
      if(command==='herdr_chat'){fixture.actions.push({kind:`chat:${(args.action as {kind:string}).kind}`});return {kind:'status',available:false};}
      if(command==='herdr_pane_input'){
        if(args.sessionId!=='confirmed-display')throw new Error('Wrong synthetic Herdr display');
        const action=args.action as {kind:string;operation:number;receipt?:string};fixture.actions.push(action);
        if(action.kind==='prepare'){
          if(fixture.prepare==='unsupported')throw {kind:'herdr_pane_input_unsupported',message:'Synthetic unsupported host'};
          return fixture.prepare==='changed'?{...prepared,occupant:{...prepared.occupant,terminalId:'term-replaced'}}:prepared;
        }
        if(action.kind==='confirm')return bound;
        if(action.kind==='release')return {kind:'released'};
        if(fixture.input!=='ok')throw {kind:`herdr_pane_input_${fixture.input}`,message:`Synthetic ${fixture.input}`};
        return {kind:'delivered',nextOperation:action.operation+1};
      }
      if(command==='write'){fixture.writes++;return;}
      if(command==='apple_status_capability')return {available:false,reason:'Synthetic fixture.'};
      if(command.startsWith('plugin:event|') || ['resize','ack_output','disconnect','cancel_credential_auth'].includes(command))return;
      throw new Error(`Unexpected synthetic Herdr pane input command: ${command}`);
    };
  },{tree:paneTree,prepared:panePrepared,bound:paneBound});
  await page.goto('/');
  if(test.info().project.name==='phone')await page.getByRole('button',{name:'Open hosts',exact:true}).click();
  await page.getByRole('button',{name:'Connect to Fixture',exact:true}).click();await page.getByLabel('Password',{exact:true}).fill('synthetic-entry');await page.getByRole('button',{name:'Connect',exact:true}).click();
  await (await workspaceControl(page,'Sessions')).click();await page.getByRole('button',{name:'List herdr sessions',exact:true}).click();await page.getByRole('button',{name:'Attach herdr work',exact:true}).click();await expect(page.getByRole('tab')).toHaveCount(2);
  await (await workspaceControl(page,'Transcript')).click();await page.getByLabel('Transcript path',{exact:true}).fill(tmuxChatSource.path);await page.getByRole('button',{name:'Open transcript',exact:true}).click();
  // The rest of the walk is in the language under test; its state survives the change.
  await page.evaluate(async language=>{const {savePreferences,getPreferences}=await import('/src/preferences.ts');savePreferences({...getPreferences(),uiLanguage:language});},locale);
  const region=page.getByRole('region',{name:text.chatTerminalTitle,exact:true});await expect(region).toBeVisible();
  const mark=await page.evaluate(()=>window.paneFixture.commands.length);
  const composer=page.getByRole('textbox',{name:text.chatDraftLabel,exact:true});
  const stage=page.getByRole('button',{name:text.chatStage,exact:true});
  const choosePane=region.getByRole('radio');
  const alert=region.getByRole('alert');
  const pane=(...keys:(keyof typeof english)[])=>keys.map(key=>region.getByRole('button',{name:text[key],exact:true}));
  const review=async()=>{await choosePane.first().check();await region.getByRole('button',{name:text.chatPaneReview,exact:true}).click();};
  const confirm=async()=>{await review();await region.getByRole('button',{name:text.chatPaneConfirm,exact:true}).click();await expect(region.getByRole('button',{name:text.chatPaneSend,exact:true})).toBeVisible();};

  // Stage is the default; the stock path is offered only once the guard proved unavailable, and choosing writes nothing.
  await composer.fill(first);await expect(stage).toBeEnabled();
  await expect(region.getByRole('button',{name:text.chatPaneChoose,exact:true})).toHaveCount(0);
  await region.getByRole('button',{name:text.chatTerminalChoose,exact:true}).click();
  await expect(alert).toHaveText(text.chatHerdrUnavailable);
  await region.getByRole('button',{name:text.chatPaneChoose,exact:true}).click();
  await expect(choosePane).toHaveCount(2);
  await expect(region.getByText(text.chatPaneShell,{exact:true})).toBeVisible();
  expect(await noOverflow(region)).toBe(true);
  // Keyboard path: the radios move with the arrow keys and Review is a button.
  await choosePane.first().focus();await page.keyboard.press('ArrowDown');await expect(choosePane.nth(1)).toBeChecked();
  await page.keyboard.press('ArrowUp');await expect(choosePane.first()).toBeChecked();
  const reviewButton=region.getByRole('button',{name:text.chatPaneReview,exact:true});await reviewButton.focus();await page.keyboard.press('Enter');
  const [confirmButton]=pane('chatPaneConfirm');await expect(confirmButton).toBeVisible();
  await expect(region.getByRole('heading',{name:text.chatPaneConfirmTitle,exact:true})).toBeFocused();
  // The confirmation names the current occupant and what stock Herdr cannot promise.
  for(const value of [paneOccupant.terminalId,paneOccupant.agent,paneOccupant.cwd,paneOccupant.label,paneOccupant.title,'work'])await expect(region.getByText(value,{exact:true})).toBeVisible();
  await expect(region.getByText(text.chatPaneOccupant,{exact:true})).toBeVisible();
  await expect(confirmButton).toHaveAccessibleDescription(text.chatPaneOccupant);
  expect(await noOverflow(region)).toBe(true);
  expect(await page.evaluate(()=>window.paneFixture.actions.map(action=>action.kind))).toEqual(['chat:status','prepare']);
  expect(await inputs(page)).toBe(0);
  await confirmButton.click();
  const [send,escape]=pane('chatPaneSend','chatPaneEscape');await expect(send).toBeVisible();
  await send.click();await expect(region.getByText(text.chatPaneSent,{exact:true})).toBeVisible();await expect(composer).toHaveValue('');
  await escape.click();await expect(region.getByText(text.chatPaneEscaped,{exact:true})).toBeVisible();
  expect(await noOverflow(region)).toBe(true);
  // A lost or retired server ends the confirmation, keeps the draft and sends nothing again.
  await composer.fill(second);await page.evaluate(()=>{window.paneFixture.input='retired';});
  await send.click();await expect(alert).toHaveText(text.chatPaneRetired);await expect(region.getByText(text.chatPaneDraftKept,{exact:true})).toBeVisible();
  await expect(composer).toHaveValue(second);await expect(send).toHaveCount(0);await expect(stage).toBeEnabled();
  expect(await inputs(page)).toBe(3);expect(await noOverflow(region)).toBe(true);
  // Another terminal in the pane than the list showed.
  await page.evaluate(()=>{window.paneFixture.prepare='changed';});
  await review();await expect(alert).toHaveText(text.chatPaneStale);await expect(composer).toHaveValue(second);await expect(confirmButton).toHaveCount(0);
  // A host that cannot run the actor.
  await page.evaluate(()=>{window.paneFixture.prepare='unsupported';});
  await review();await expect(alert).toHaveText(text.chatPaneUnsupported);await expect(composer).toHaveValue(second);
  // A lost acknowledgement is never resent.
  await page.evaluate(()=>{window.paneFixture.prepare='ok';window.paneFixture.input='uncertain';});
  await composer.fill(third);await confirm();const before=await inputs(page);
  await send.click();await expect(alert).toHaveText(text.chatPaneUncertain);await expect(composer).toHaveValue(third);
  expect(await inputs(page)).toBe(before+1);await expect(send).toHaveCount(0);
  // Leaving the transcript retires a confirmation that is standing.
  await page.evaluate(()=>{window.paneFixture.input='ok';});
  await confirm();await page.getByLabel(text.chatPath,{exact:true}).fill('/different-source.jsonl');await expect(region).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>window.paneFixture.actions.at(-1))).toEqual({kind:'release',receipt:paneReceipt});
  const written=await page.evaluate(()=>window.paneFixture);
  expect(written.writes).toBe(0);
  // Nothing focused, renamed, closed or typed through another route: Chat used only the tree reads, the guard probe and the pane commands.
  expect(written.commands.slice(mark).filter(command=>command.startsWith('herdr_') && !['herdr_tree','herdr_chat','herdr_pane_input'].includes(command))).toEqual([]);
  expect(written.actions.filter(action=>action.kind==='input').map(action=>action.input)).toEqual([{kind:'send',text:first},{kind:'request_stop'},{kind:'send',text:second},{kind:'send',text:third}]);
  expect(written.actions.find(action=>action.kind==='confirm')).toEqual({kind:'confirm',candidate:paneCandidate,source:tmuxChatSource});
});
