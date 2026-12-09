import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';

/** The Activity inbox is the notification inbox: unread first, rows apart, and a tap opens the originating session. */
/** Runs in the phone and desktop projects. */
{
  test('Activity lists unread notifications as separate rows and opens the originating session',async({page})=>{
    await openLocalizedApp(page,'en');
    await page.evaluate(async()=>{
      const {updateInbox}=await import('/src/notificationStore.ts');
      const {agentBoardSession}=await import('/src/test/agentBoardData.ts');
      const row=(id:string,agent:string,read:boolean)=>({id:id.repeat(64),eventId:id.repeat(64),sessionId:agentBoardSession,hostId:agentBoardSession,hostName:'Board host',agent,project:'/srv/api',agentSessionId:'s',state:'done' as const,updatedAt:'2026-10-25T12:00:00.000Z',paneId:'%3',...(read?{readEventId:id.repeat(64)}:{})});
      updateInbox({rows:[row('a','Claude Code',false),row('b','Codex',false),row('c','Gemini',true)]});
      (await import('/e2e/fixtures/inboxBoard.ts')).mountInboxBoard();
    });
    const rows=page.locator('.agent-board-fixture .notification-panel').getByRole('article');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({hasText:'Gemini'})).toHaveCount(0);
    const [first,second]=await Promise.all([rows.nth(0).boundingBox(),rows.nth(1).boundingBox()]);
    // Stacked on a phone, side by side in the desktop grid: either way the cards do not touch.
    expect(Math.max(second!.y-(first!.y+first!.height),second!.x-(first!.x+first!.width))).toBeGreaterThanOrEqual(8);
    await rows.first().getByRole('button',{name:'Open connected session'}).click();
    expect(await page.evaluate(()=>(window as unknown as {opened:{paneId:string}[]}).opened)).toMatchObject([{paneId:'%3'}]);
    await expect(rows).toHaveCount(1);
    await page.getByRole('checkbox',{name:'Show read'}).check();
    await expect(rows).toHaveCount(3);
  });
}
