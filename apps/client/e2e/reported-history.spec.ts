import {workspaceControl} from './fixtures/workspaceControl';
import {connectHost} from './fixtures/connectHost';
import {expect,test} from '@playwright/test';
import {idleHostSettings,installNativeBridge} from './fixtures/nativeBridge';

declare global {interface Window {reportedHistoryCalls:{command:string;args:Record<string,unknown>}[]}}
test('reported Claude history prefills its exact SSH terminal and waits for explicit file Open with safe defaults',async({page},testInfo)=>{
  await installNativeBridge(page);
  await page.addInitScript(hostSettings=>{
    window.reportedHistoryCalls=[];
    window.nativeFixtureInvoke=async(command,args)=>{
      window.reportedHistoryCalls.push({command,args});
      if(command==='list_hosts')return [{id:'history-host',name:'History host',hostname:'fixture.invalid',username:'owner',port:22}];
      if(command==='local_capability')return {available:false,reason:'Synthetic reported-history browser fixture.'};
      if(command==='transport_capabilities')return {mosh:false,et:false};
      if(command==='has_credentials')return false;
      if(command==='connect')return {sessionId:'ssh-history-exact'};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:'claude-opaque-id',agent:'Claude Code',project:'/workspace',state:'working',updatedAt:'2026-10-24T19:30:00Z',summary:'Reported history fixture',paneId:'%3',eventCount:1},{sessionId:'codex-opaque-id',agent:'Codex',project:'/workspace',state:'done',updatedAt:'2026-10-24T19:20:00Z',summary:'Codex fixture without history',paneId:'%4',eventCount:1}]};
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(command in hostSettings)return hostSettings[command as keyof typeof hostSettings];
      if(command==='board_keep_awake_status')return {available:false,active:false,reason:'Synthetic fixture',epoch:'1/11111111-1111-4111-8111-111111111111',ticket:0};
      if(command==='agent_reported_history')return {schemaVersion:1,status:'available',sessionId:'claude-opaque-id',path:'/workspace/Claude 世界.jsonl ',reportedAt:'2026-10-24T19:30:00Z',paneId:'%3'};
      if(command==='agent_transcript')return {schemaVersion:1,agent:'claude',view:'record_stream',messages:[{id:'recorded',role:'assistant',blocks:[{type:'text',text:'Explicitly opened recorded history.'}]}],nextOffset:1,hasMore:false};
      if(command==='apple_status_capability')return {available:false,reason:'Synthetic fixture'};
      if(command.startsWith('plugin:event|') || ['cancel_credential_auth','resize','ack_output','disconnect'].includes(command))return;
      throw new Error(`Unexpected reported-history browser command: ${command}`);
    };
  },idleHostSettings);
  await connectHost(page,'History host',testInfo.project.name==='phone');
  await (await workspaceControl(page,'Agents')).click();
  await page.getByRole('button',{name:'Reported agent activity',exact:true}).click();
  if(testInfo.project.name==='phone') {
    const details=page.getByRole('region',{name:'Selected report',exact:true});
    await page.getByRole('button',{name:'View Codex report for /workspace',exact:true}).press('Enter');
    await expect(details).toContainText('Codex fixture without history');
    await expect(details.getByRole('button',{name:'Use reported history',exact:true})).toHaveCount(0);
    await details.getByRole('button',{name:'Back',exact:true}).click();
    const row=page.getByRole('button',{name:'View Claude Code report for /workspace',exact:true});
    const search=page.getByRole('searchbox',{name:'Search reported agents'});
    await search.fill('/workspace');
    await search.evaluate(input=>input.addEventListener('blur',()=>{
      // The Android WebView can move the row during focus transfer, before dispatching mouseup.
      const trigger=document.querySelector<HTMLElement>('.agent-report-row[aria-label^="View Claude Code"]');
      if(trigger)trigger.style.transform='translateY(180px)';
    },{once:true}));
    await row.tap();
    await expect(details).toBeFocused();
    await expect(row).toBeHidden();
    await details.getByRole('button',{name:'Use reported history',exact:true}).click();
  } else await page.getByRole('button',{name:'Use reported history',exact:true}).click();
  await expect(page.getByLabel('Transcript path',{exact:true})).toHaveValue('/workspace/Claude 世界.jsonl ');
  await expect(page.getByRole('combobox',{name:'Agent',exact:true})).toHaveValue('claude');
  await expect(page.getByRole('combobox',{name:'View',exact:true})).toHaveValue('records');
  await expect(page.getByLabel('Include recorded images',{exact:true})).not.toBeChecked();
  await expect(page.getByLabel('Follow selected Claude branch',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('Draft for this terminal',{exact:true})).toHaveValue('');
  await expect(page.getByText('This reported history may be old. Its running agent is unverified. Press Open transcript to read the file.',{exact:true})).toBeVisible();
  const before=await page.evaluate(()=>window.reportedHistoryCalls);
  expect(before.filter(({command})=>command==='agent_reported_history').map(({args})=>args)).toEqual([{sessionId:'ssh-history-exact',agentSessionId:'claude-opaque-id'}]);
  expect(before.filter(({command})=>['agent_transcript','agent_transcripts','write'].includes(command))).toEqual([]);
  await page.getByRole('button',{name:'Open transcript',exact:true}).click();await expect(page.getByText('Explicitly opened recorded history.',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.reportedHistoryCalls.filter(({command})=>command==='agent_transcript').map(({args})=>args))).toEqual([{sessionId:'ssh-history-exact',agent:'claude',path:'/workspace/Claude 世界.jsonl ',offset:0}]);
});
