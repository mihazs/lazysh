import type {Page} from '@playwright/test';
import {openLocalizedApp} from './localizedApp';
import type {mountAgentBoard} from './AgentBoardHarness';
declare global {interface Window {agentBoard:ReturnType<typeof mountAgentBoard>;}}

/** Opens the app in `locale` with the real agent board mounted on a host whose companion updates by `policy`. */
export async function openPolicyBoard(page:Page,locale:string,policy:'install'|'notify'|'off') {
  await openLocalizedApp(page,locale);
  await page.evaluate(async policy=>{
    const {mountAgentBoard}=await import('/e2e/fixtures/AgentBoardHarness.tsx');
    window.agentBoard=mountAgentBoard();
    window.agentBoard.setCompanionSettings({schemaVersion:1,revision:7,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true,autoUpdate:{revision:2,policy}});
  },policy);
}
