import {expect,it,vi} from 'vitest';
import {showAgent} from './agentViewScenarios';
import type {ReportingAgent} from './reportingAgent';

vi.mock('./reportingAgent',()=>({
  ReportingAgent:{switcher:'owned-switcher'},TmuxReportingAgent:{},
}));

it.each(['present','missing','empty'])('retains the original owned follow error without another driver read (host log %s)',async(logState)=>{
  const primary=new Error('original invalid driver session');
  const second=new Error('diagnostic read after shutdown');
  const getText=vi.fn().mockResolvedValueOnce('x'.repeat(600)+'owned previous turn').mockRejectedValueOnce(primary).mockRejectedValue(second);
  const view={waitForDisplayed:vi.fn().mockResolvedValue(undefined),getText};
  const log=logState==='missing'?vi.fn().mockRejectedValue(second):vi.fn().mockResolvedValue(logState==='empty'?[]:['HOLD','SUBMIT held prompt','OPENCODE_REPORT_EXIT Stop 0','CLAUDE_REPORT_EXIT SessionStart 0','CLAUDE_REPORT_EXIT Notification 1','CLAUDE_REPORT_EXIT Stop not-a-numeric-receipt']);
  const browser={$:vi.fn().mockResolvedValueOnce({click:vi.fn().mockResolvedValue(undefined)}).mockResolvedValueOnce(view),
    waitUntil:async(predicate:()=>Promise<boolean>)=>{expect(await predicate()).toBe(false);await predicate();}};
  const gui={stage:'owned SSH terminal prompt'};
  const agent={browser,gui,log} as unknown as ReportingAgent;
  const failure=await showAgent(agent,'held prompt').catch(error=>error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).cause).toBe(primary);
  expect((failure as Error).message).toContain('original invalid driver session');
  expect((failure as Error).message).toContain('owned previous turn');
  expect((failure as Error).message).not.toContain('x'.repeat(513));
  expect((failure as Error).message).toContain(`"expectedSubmitted":${logState==='present'?'true':'null'}`);
  expect((failure as Error).message).toContain(logState==='present'
    ? '"steps":["OPENCODE_REPORT_EXIT Stop 0","CLAUDE_REPORT_EXIT SessionStart 0","CLAUDE_REPORT_EXIT Notification 1"]'
    : '"steps":null');
  expect((failure as Error).message).not.toContain('not-a-numeric-receipt');
  expect(getText).toHaveBeenCalledTimes(2);
  expect(gui.stage).toBe('owned Agent view follow');
});
